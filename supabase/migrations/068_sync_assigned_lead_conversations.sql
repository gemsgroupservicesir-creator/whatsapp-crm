-- Backfill and synchronize conversation_id & conversations.assigned_agent_id
-- for all already-assigned Meta leads so agents immediately see their assigned
-- leads and WhatsApp threads under 067_agent_inbox_lead_isolation RLS.

DO $$
DECLARE
  r RECORD;
  v_conv_id uuid;
  v_creator_user_id uuid;
BEGIN
  -- 1. Link or create conversations for assigned leads missing conversation_id
  FOR r IN
    SELECT
      l.id AS lead_id,
      l.account_id,
      l.contact_id,
      l.assigned_to,
      l.created_at,
      a.owner_user_id
    FROM public.meta_lead_logs l
    LEFT JOIN public.accounts a ON a.id = l.account_id
    WHERE l.assigned_to IS NOT NULL
      AND l.contact_id IS NOT NULL
      AND l.conversation_id IS NULL
  LOOP
    SELECT c.id
      INTO v_conv_id
      FROM public.conversations c
     WHERE c.account_id = r.account_id
       AND c.contact_id = r.contact_id
     ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC NULLS LAST
     LIMIT 1;

    IF v_conv_id IS NULL THEN
      v_creator_user_id := COALESCE(r.owner_user_id, r.assigned_to);
      INSERT INTO public.conversations (
        account_id,
        user_id,
        contact_id,
        status,
        assigned_agent_id,
        unread_count,
        ai_autoreply_disabled,
        last_message_at
      )
      VALUES (
        r.account_id,
        v_creator_user_id,
        r.contact_id,
        'open',
        r.assigned_to,
        0,
        false,
        COALESCE(r.created_at, now())
      )
      RETURNING id INTO v_conv_id;
    END IF;

    UPDATE public.meta_lead_logs
       SET conversation_id = v_conv_id
     WHERE id = r.lead_id;
  END LOOP;

  -- 2. Sync stale conversations.assigned_agent_id from assigned meta_lead_logs
  UPDATE public.conversations c
     SET assigned_agent_id = l.assigned_to,
         updated_at = now()
    FROM public.meta_lead_logs l
   WHERE l.conversation_id = c.id
     AND l.assigned_to IS NOT NULL
     AND c.assigned_agent_id IS DISTINCT FROM l.assigned_to;
END
$$;
