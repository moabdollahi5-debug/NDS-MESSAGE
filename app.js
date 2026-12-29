(() => {
  const $ = (s) => document.querySelector(s);
  const state = { supabase: null, user: null, conversationId: null, key: null, channel: null, pendingImage: null, messages: new Map(), objectUrls: [] };
  const DEFAULT_URL = "https://bzegbqjuzoeqznfqsmlz.supabase.co";
  const CONFIG_KEY = "nds-message-supabase-config-v2";
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const KEY_SALT = enc.encode("NDS-MESSAGE|shared-chat-key|v1|public-salt");

  function status(message, where = "auth") { (where === "chat" ? $("#chatStatus") : $("#authStatus")).textContent = message || ""; }
  function showAuth(message = "") { $("#authView").classList.remove("hidden"); $("#chatView").classList.add("hidden"); status(message); }
  function showChat() { $("#authView").classList.add("hidden"); $("#chatView").classList.remove("hidden"); }
  function b64(bytes) { let s = ""; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); }
  function unb64(value) { const s = atob(value); const a = new Uint8Array(s.length); for (let i=0;i<s.length;i++) a[i]=s.charCodeAt(i); return a; }
  function uuid() { return crypto.randomUUID(); }
  function timeLabel(value) { return new Date(value).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}); }
  function isRtl(value) { return /[\u0590-\u08FF]/.test(value); }
  function setComposerEnabled(enabled) { $("#messageInput").disabled = !enabled; $("#sendBtn").disabled = !enabled; $("#attachBtn").disabled = !enabled; }
  function clearUrls() { state.objectUrls.forEach(URL.revokeObjectURL); state.objectUrls = []; }

  function loadConfig() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}"); } catch {}
    $("#supabaseUrl").value = saved.url || DEFAULT_URL;
    $("#supabaseKey").value = saved.key || "";
  }
  function saveConfig() {
    const url = $("#supabaseUrl").value.trim().replace(/\/+$/,"");
    const key = $("#supabaseKey").value.trim();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) throw new Error("Enter a valid Supabase project URL.");
    if (!key || key.length < 20) throw new Error("Enter your Supabase Publishable key.");
    localStorage.setItem(CONFIG_KEY, JSON.stringify({url,key}));
    status("Connection settings saved on this device.");
  }
  function makeClient() {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
    if (!saved.url || !saved.key) throw new Error("Add your Supabase URL and Publishable key in Connection settings.");
    if (!window.supabase?.createClient) throw new Error("Supabase library did not load. Check your internet connection and reload.");
    state.supabase = window.supabase.createClient(saved.url, saved.key, { auth: { persistSession:true, autoRefreshToken:true, detectSessionInUrl:true } });
  }

  async function signIn(event) {
    event.preventDefault(); status("Signing in…");
    try {
      saveConfig();
      makeClient();
      const {data,error} = await state.supabase.auth.signInWithPassword({email:$("#email").value.trim(),password:$("#password").value});
      if (error) throw error;
      await startSession(data.user);
    } catch (e) { status(e.message || "Sign-in failed."); }
  }

  async function startSession(user) {
    state.user = user;
    showChat();
    $("#signedInEmail").textContent = user.email || user.id;
    $("#conversationTitle").textContent = "Private conversation";
    $("#peerAvatar").textContent = (user.email || "N").slice(0,1).toUpperCase();
    $("#connectionLabel").textContent = "Finding your private conversation…";
    status("", "chat");
    setComposerEnabled(false);
    $("#keySetup").classList.add("hidden");
    const {data:members,error} = await state.supabase.from("conversation_members").select("conversation_id,user_id").eq("user_id",user.id);
    if (error) throw new Error("Could not load conversation membership: " + error.message);
    const ids = [...new Set((members || []).map(x => x.conversation_id))];
    if (ids.length !== 1) throw new Error(ids.length === 0 ? "This account is not a member of a conversation." : "This account belongs to more than one conversation. This build expects one private conversation.");
    state.conversationId = ids[0];
    const {data:conv,error:convError} = await state.supabase.from("conversations").select("title").eq("id",state.conversationId).maybeSingle();
    if (!convError && conv?.title) $("#conversationTitle").textContent = conv.title;
    $("#connectionLabel").textContent = "Connected · waiting for encryption key";
    $("#keySetup").classList.remove("hidden");
    await loadMessages();
    subscribeRealtime();
  }

  async function deriveKey(passphrase) {
    if (passphrase.length < 20) throw new Error("Use a passphrase with at least 20 characters.");
    const material = await crypto.subtle.importKey("raw", enc.encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({name:"PBKDF2",salt:KEY_SALT,iterations:310000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  }
  async function encryptBytes(bytes) {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},state.key,bytes);
    return {ciphertext:b64(cipher),nonce:b64(nonce)};
  }
  async function decryptBytes(ciphertext,nonce) {
    return crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(nonce)},state.key,unb64(ciphertext));
  }
  async function unlock(event) {
    event.preventDefault();
    try {
      status("Deriving encryption key…","chat");
      state.key = await deriveKey($("#sharedPassphrase").value);
      $("#sharedPassphrase").value = "";
      $("#keySetup").classList.add("hidden");
      $("#connectionLabel").textContent = "End-to-end encryption unlocked";
      setComposerEnabled(true);
      await renderAllMessages();
      status("Conversation unlocked on this device.","chat");
    } catch(e) { state.key = null; status(e.message || "Could not unlock conversation.","chat"); }
  }

  async function loadMessages() {
    const {data,error} = await state.supabase.from("messages")
      .select("id,conversation_id,sender_id,client_message_id,ciphertext,nonce,key_version,message_type,created_at")
      .eq("conversation_id",state.conversationId).order("created_at",{ascending:true}).limit(300);
    if (error) throw new Error("Could not load messages: " + error.message);
    for (const row of data || []) state.messages.set(row.id,row);
    if (state.key) await renderAllMessages();
  }
  function subscribeRealtime() {
    if (state.channel) state.supabase.removeChannel(state.channel);
    state.channel = state.supabase.channel("nds-private-" + state.conversationId)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"messages",filter:"conversation_id=eq."+state.conversationId},payload=>{
        if (payload.new) { state.messages.set(payload.new.id,payload.new); if (state.key) renderAllMessages(); }
      }).subscribe((s)=>{ if(s==="SUBSCRIBED") $("#connectionLabel").textContent = state.key ? "Live · end-to-end encrypted" : "Live · encryption locked"; });
  }

  async function renderAllMessages() {
    if (!state.key) return;
    clearUrls();
    const box = $("#messages");
    box.innerHTML = "";
    const rows = [...state.messages.values()].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));
    if (!rows.length) {
      box.innerHTML = '<div class="empty-state"><div class="empty-orbit">✳</div><h3>Your space. Just the two of you.</h3><p>Messages are end-to-end encrypted on your device.</p></div>';
      return;
    }
    for (const row of rows) {
      const mine = row.sender_id === state.user.id;
      const wrap = document.createElement("div"); wrap.className = "message-row " + (mine ? "mine" : "theirs");
      const bubble = document.createElement("div"); bubble.className = "message-bubble";
      try {
        const plain = await decryptBytes(row.ciphertext,row.nonce);
        if (row.message_type === "image") {
          const url = URL.createObjectURL(new Blob([plain],{type:"image/jpeg"})); state.objectUrls.push(url);
          const img = document.createElement("img"); img.className="message-image"; img.src=url; img.alt="Encrypted shared image";
          img.addEventListener("click",()=>{ $("#largeImage").src=url; $("#imageDialog").showModal(); });
          bubble.appendChild(img);
        } else {
          const text = dec.decode(plain); bubble.textContent = text; bubble.dir = isRtl(text) ? "rtl" : "ltr";
        }
      } catch {
        bubble.textContent = "Unable to decrypt this message. Check that both devices use the same passphrase.";
        bubble.classList.add("decrypt-error");
      }
      const meta = document.createElement("div"); meta.className="message-meta";
      meta.textContent = timeLabel(row.created_at) + (mine ? " · ✓" : "");
      wrap.append(bubble,meta); box.appendChild(wrap);
    }
    box.scrollTop = box.scrollHeight;
  }

  async function sendPayload(bytes, type) {
    if (!state.key || !state.conversationId) throw new Error("Unlock the conversation first.");
    const encrypted = await encryptBytes(bytes);
    const row = {conversation_id:state.conversationId,sender_id:state.user.id,client_message_id:uuid(),ciphertext:encrypted.ciphertext,nonce:encrypted.nonce,key_version:1,message_type:type};
    const {data,error} = await state.supabase.from("messages").insert(row).select("id,conversation_id,sender_id,client_message_id,ciphertext,nonce,key_version,message_type,created_at").single();
    if (error) throw error;
    state.messages.set(data.id,data);
    await renderAllMessages();
  }
  async function sendText(event) {
    event.preventDefault();
    const value = $("#messageInput").value.trim();
    if (!value || !state.key) return;
    $("#sendBtn").disabled = true;
    try {
      await sendPayload(enc.encode(value),"text");
      $("#messageInput").value=""; resizeTextarea(); $("#charCount").textContent="0 / 5000";
      status("Message sent securely.","chat");
    } catch(e) { status("Send failed: " + (e.message || "Unknown error"),"chat"); }
    finally { $("#sendBtn").disabled = !state.key; }
  }
  function resizeTextarea() { const el=$("#messageInput"); el.style.height="auto"; el.style.height=Math.min(el.scrollHeight,130)+"px"; }
  async function prepareImage(file) {
    if (!file || !file.type.startsWith("image/")) throw new Error("Choose a valid image.");
    if (file.size > 12*1024*1024) throw new Error("Choose an image smaller than 12 MB.");
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
    const canvas = document.createElement("canvas"); canvas.width=Math.round(bitmap.width*scale); canvas.height=Math.round(bitmap.height*scale);
    const ctx=canvas.getContext("2d"); ctx.drawImage(bitmap,0,0,canvas.width,canvas.height); bitmap.close?.();
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.78));
    if (!blob) throw new Error("Could not process this image.");
    if (blob.size > 1.5*1024*1024) throw new Error("Compressed image is still too large. Choose a smaller image.");
    state.pendingImage = blob;
    $("#previewImg").src=URL.createObjectURL(blob);
    $("#previewName").textContent=file.name || "Image ready";
    $("#imagePreview").classList.remove("hidden");
  }
  async function sendImage() {
    if (!state.pendingImage) return;
    $("#sendBtn").disabled=true;
    try {
      const bytes=await state.pendingImage.arrayBuffer();
      await sendPayload(bytes,"image");
      state.pendingImage=null; $("#imagePreview").classList.add("hidden"); $("#imageInput").value="";
      status("Image encrypted and sent.","chat");
    } catch(e) { status("Image send failed: "+(e.message||"Unknown error"),"chat"); }
    finally { $("#sendBtn").disabled=!state.key; }
  }
  async function signOut() {
    state.key=null; state.conversationId=null; state.messages.clear(); clearUrls();
    if (state.channel) { await state.supabase.removeChannel(state.channel); state.channel=null; }
    await state.supabase.auth.signOut();
    showAuth("Signed out. Your encryption key has been cleared.");
  }
  function lock() {
    state.key=null; clearUrls(); $("#messages").innerHTML='<div class="empty-state"><div class="empty-orbit">⌑</div><h3>Conversation locked</h3><p>Enter your shared passphrase to decrypt messages on this device.</p></div>';
    $("#keySetup").classList.remove("hidden"); setComposerEnabled(false); $("#securityDialog").close();
    $("#connectionLabel").textContent="Encryption locked";
  }

  $("#authForm").addEventListener("submit",signIn);
  $("#saveConfigBtn").addEventListener("click",()=>{try{saveConfig();}catch(e){status(e.message);}});
  $("#keyForm").addEventListener("submit",unlock);
  $("#composer").addEventListener("submit",event=>{ if(state.pendingImage){event.preventDefault();sendImage();} else sendText(event); });
  $("#messageInput").addEventListener("input",()=>{resizeTextarea();$("#charCount").textContent=$("#messageInput").value.length+" / 5000";});
  $("#messageInput").addEventListener("keydown",event=>{if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();$("#composer").requestSubmit();}});
  $("#attachBtn").addEventListener("click",()=>$("#imageInput").click());
  $("#imageInput").addEventListener("change",async e=>{try{await prepareImage(e.target.files[0]);}catch(err){status(err.message,"chat");}});
  $("#removeImageBtn").addEventListener("click",()=>{state.pendingImage=null;$("#imagePreview").classList.add("hidden");$("#imageInput").value="";});
  $("#settingsBtn").addEventListener("click",()=>$("#securityDialog").showModal());
  $("#lockBtn").addEventListener("click",lock);
  $("#signOutBtn").addEventListener("click",signOut);
  $("#closeImageDialog").addEventListener("click",()=>$("#imageDialog").close());
  loadConfig();
  if ("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));
  (async()=> {
    try {
      makeClient();
      const {data:{session}}=await state.supabase.auth.getSession();
      if(session?.user) await startSession(session.user);
      state.supabase.auth.onAuthStateChange(async(event,session)=>{
        if(event==="SIGNED_OUT") showAuth("You have signed out.");
        else if(event==="SIGNED_IN" && session?.user && !state.user) { try{await startSession(session.user);}catch(e){showAuth(e.message);} }
      });
    } catch(e) { status(e.message); }
  })();
})();