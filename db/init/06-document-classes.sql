-- The disease classes of a document (#133): a topic file of crawler/topics/, or 'none' for a
-- document about no disease. Written by `crawler classify`; a run with another classifier
-- replaces all rows of a document. research/document-classes.md explains the threshold.
CREATE TABLE IF NOT EXISTS document_classes (
    document_id text NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    class       text NOT NULL,
    probability real NOT NULL CHECK (probability >= 0 AND probability <= 1),
    classifier  text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, class)
);
CREATE INDEX IF NOT EXISTS document_classes_class ON document_classes (class);
