-- ============================================================
-- 069_strict_agent_inbox_privacy.sql
--
-- Tightens Inbox & Contacts privacy to mirror Leads tab 1:1:
-- - Owners & Admins ("Gems Education") see all workspace conversations,
--   messages, and contacts across all counselors.
-- - Agents ONLY see conversations where conversations.assigned_agent_id = auth.uid()
--   (removing cross-agent duplicate-lead contact sharing and fixing the
--   conversations_update WITH CHECK policy from migration 067).
-- - Agents ONLY see contacts linked to their own conversations/leads.
-- ============================================================

CREATE OR REPLACE FUNCTION public.can_access_conversation(
  target_account_id UUID,
  target_conv_id UUID,
  target_contact_id UUID,
  target_assigned_agent_id UUID
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_account_member(target_account_id, 'admin')
    OR (
      public.is_account_member(target_account_id)
      AND target_assigned_agent_id = auth.uid()
    );
$$;

ALTER FUNCTION public.can_access_conversation(UUID, UUID, UUID, UUID) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.can_access_conversation(UUID, UUID, UUID, UUID)
  TO authenticated, service_role;

-- Fix unqualified column references in conversations_update WITH CHECK (from 067)
DROP POLICY IF EXISTS conversations_update ON public.conversations;

CREATE POLICY conversations_update ON public.conversations
  FOR UPDATE
  USING (
    public.is_account_member(account_id, 'agent')
    AND public.can_access_conversation(account_id, id, contact_id, assigned_agent_id)
  )
  WITH CHECK (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id, 'agent')
      AND assigned_agent_id = auth.uid()
    )
  );

-- Scope contacts_select so agents only view contact phone numbers belonging
-- to their own assigned leads, assigned conversations, or contacts they created.
DROP POLICY IF EXISTS contacts_select ON public.contacts;

CREATE POLICY contacts_select ON public.contacts
  FOR SELECT
  USING (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id)
      AND (
        user_id = auth.uid()
        OR EXISTS (
          SELECT 1
          FROM public.conversations c
          WHERE c.account_id = contacts.account_id
            AND c.contact_id = contacts.id
            AND c.assigned_agent_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
          FROM public.meta_lead_logs l
          WHERE l.account_id = contacts.account_id
            AND l.contact_id = contacts.id
            AND l.assigned_to = auth.uid()
        )
      )
    )
  );

-- Backfill unassigned personal/owner conversations that have agent messages
-- (e.g., workspace owner's test/personal chats) and aren't unassigned leads.
UPDATE public.conversations c
   SET assigned_agent_id = c.user_id,
       updated_at = now()
 WHERE c.assigned_agent_id IS NULL
   AND EXISTS (
     SELECT 1
       FROM public.messages m
      WHERE m.conversation_id = c.id
        AND m.sender_type = 'agent'
        AND m.sender_id = c.user_id
   );
