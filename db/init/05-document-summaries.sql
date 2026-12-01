-- Generated text is kept separately from the crawler's original abstract or description.
-- Preserve the older claim/lease cache if a previous local version created it under this name.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'document_summaries' AND column_name = 'claim'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'document_summaries' AND column_name = 'input_hash'
    ) THEN
        ALTER TABLE document_summaries RENAME TO document_summaries_legacy;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS document_summaries (
    document_id text NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    input_hash  text NOT NULL,
    generator   text NOT NULL,
    summary     text NOT NULL CHECK (length(trim(summary)) > 0),
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, input_hash, generator)
);
