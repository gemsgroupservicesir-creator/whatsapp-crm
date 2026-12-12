-- ============================================================
-- 067_agent_inbox_lead_isolation.sql
--
-- Scopes Inbox conversations, WhatsApp messages, and CRM leads per agent:
-- - Owners & Admins continue to see workspace-wide leads & conversations so they
--   can allocate leads across agents.
-- - Agents ONLY see leads allocated to them (meta_lead_logs.assigned_to = auth.uid())
--   and conversations/messages belonging to them or their assigned leads.
--   They never see another agent's WhatsApp messages or unassigned threads.
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_conversations_account_assigned
  ON public.conversations(account_id, assigned_agent_id);

CREATE INDEX IF NOT EXISTS idx_meta_lead_logs_conv_assigned
  ON public.meta_lead_logs(account_id, conversation_id, assigned_to);

CREATE INDEX IF NOT EXISTS idx_meta_lead_logs_contact_assigned
  ON public.meta_lead_logs(account_id, contact_id, assigned_to);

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
      AND (
        target_assigned_agent_id = auth.uid()
        OR EXISTS (
          SELECT 1
          FROM public.meta_lead_logs l
          WHERE l.account_id = target_account_id
            AND l.assigned_to = auth.uid()
            AND (
              (target_conv_id IS NOT NULL AND l.conversation_id = target_conv_id)
              OR (target_contact_id IS NOT NULL AND l.contact_id = target_contact_id)
            )
        )
      )
    );
$$;

ALTER FUNCTION public.can_access_conversation(UUID, UUID, UUID, UUID) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.can_access_conversation(UUID, UUID, UUID, UUID)
  TO authenticated, service_role;

-- ---- conversations ---------------------------------------------
DROP POLICY IF EXISTS conversations_select ON public.conversations;
DROP POLICY IF EXISTS conversations_insert ON public.conversations;
DROP POLICY IF EXISTS conversations_update ON public.conversations;
DROP POLICY IF EXISTS conversations_delete ON public.conversations;

CREATE POLICY conversations_select ON public.conversations
  FOR SELECT
  USING (
    public.can_access_conversation(account_id, id, contact_id, assigned_agent_id)
  );

CREATE POLICY conversations_insert ON public.conversations
  FOR INSERT
  WITH CHECK (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id, 'agent')
      AND assigned_agent_id = auth.uid()
    )
  );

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
      AND (
        assigned_agent_id = auth.uid()
        OR EXISTS (
          SELECT 1
          FROM public.meta_lead_logs l
          WHERE l.account_id = account_id
            AND l.assigned_to = auth.uid()
            AND (
              l.conversation_id = id
              OR l.contact_id = contact_id
            )
        )
      )
    )
  );

CREATE POLICY conversations_delete ON public.conversations
  FOR DELETE
  USING (public.is_account_member(account_id, 'admin'));

-- ---- messages --------------------------------------------------
DROP POLICY IF EXISTS messages_select ON public.messages;
DROP POLICY IF EXISTS messages_modify ON public.messages;

CREATE POLICY messages_select ON public.messages
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND public.can_access_conversation(c.account_id, c.id, c.contact_id, c.assigned_agent_id)
    )
  );

CREATE POLICY messages_modify ON public.messages
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND public.is_account_member(c.account_id, 'agent')
        AND public.can_access_conversation(c.account_id, c.id, c.contact_id, c.assigned_agent_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND public.is_account_member(c.account_id, 'agent')
        AND public.can_access_conversation(c.account_id, c.id, c.contact_id, c.assigned_agent_id)
    )
  );

-- ---- meta_lead_logs --------------------------------------------
DROP POLICY IF EXISTS "Members can view their account lead logs" ON public.meta_lead_logs;
DROP POLICY IF EXISTS "Members can update their account lead logs" ON public.meta_lead_logs;

CREATE POLICY "Members can view their account lead logs"
  ON public.meta_lead_logs FOR SELECT
  TO authenticated
  USING (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id)
      AND assigned_to = auth.uid()
    )
  );

CREATE POLICY "Members can update their account lead logs"
  ON public.meta_lead_logs FOR UPDATE
  TO authenticated
  USING (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id, 'agent')
      AND assigned_to = auth.uid()
    )
  )
  WITH CHECK (
    public.is_account_member(account_id, 'admin')
    OR (
      public.is_account_member(account_id, 'agent')
      AND assigned_to = auth.uid()
    )
  );
