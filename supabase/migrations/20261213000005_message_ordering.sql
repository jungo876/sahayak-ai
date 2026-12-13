-- Deterministic message order.
--
-- A customer message and the AI reply are written in the same transaction, and
-- now() returns the transaction's start time, so both rows got the same
-- created_at. Ordering by created_at alone then left their order to chance: the
-- inbox could show the reply above the question, and the history sent to the
-- model could swap user and assistant turns.
--
-- Fix: every message gets a strictly increasing insertion number (seq), used to
-- break ties, and created_at now records the real insert time.

alter table app.messages add column seq bigint generated always as identity;

alter table app.messages alter column created_at set default clock_timestamp();

drop index if exists app.messages_conversation_idx;
create index messages_conversation_idx on app.messages (conversation_id, created_at, seq);
