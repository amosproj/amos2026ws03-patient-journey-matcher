-- Generated text is kept separately from the crawler's original abstract or description.
-- One row per document: the summary of a newer text, model or prompt replaces the older one.
CREATE TABLE IF NOT EXISTS document_summaries (
    document_id text PRIMARY KEY REFERENCES documents (id) ON DELETE CASCADE,
    input_hash  text NOT NULL,
    generator   text NOT NULL,
    summary     text NOT NULL CHECK (length(trim(summary)) > 0),
    created_at  timestamptz NOT NULL DEFAULT now()
);
