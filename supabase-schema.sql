-- NDS MESSAGE: initial two-person chat schema (not yet wired to the demo UI)
-- Create two Supabase Auth users manually, then add their UUIDs to conversation_members.
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Private conversation',
  created_at timestamptz not null default now()
);
create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  primary key (conversation_id, user_id)
);
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists messages_conversation_created_idx on public.messages(conversation_id, created_at);
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
create policy "members can view conversations" on public.conversations for select using (
  exists(select 1 from public.conversation_members m where m.conversation_id=id and m.user_id=auth.uid())
);
create policy "members can view membership" on public.conversation_members for select using (
  user_id=auth.uid() or exists(select 1 from public.conversation_members m where m.conversation_id=conversation_id and m.user_id=auth.uid())
);
create policy "members can read messages" on public.messages for select using (
  exists(select 1 from public.conversation_members m where m.conversation_id=messages.conversation_id and m.user_id=auth.uid())
);
create policy "members can send messages as self" on public.messages for insert with check (
  sender_id=auth.uid() and exists(select 1 from public.conversation_members m where m.conversation_id=messages.conversation_id and m.user_id=auth.uid())
);
alter publication supabase_realtime add table public.messages;
-- IMPORTANT: only add exactly two trusted auth user IDs to a conversation.
-- This starter stores message bodies server-side. Do not treat it as E2EE or use it for sensitive messages yet.
