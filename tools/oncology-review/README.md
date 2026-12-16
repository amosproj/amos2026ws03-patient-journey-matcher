# Oncology review questionnaire

Generates a local German/English HTML questionnaire from the saved benchmark results. Requires Node.js; no server or database is needed.

## PDFs and generation

PDF full texts are supplied separately and are not committed to the repository. Name each file `pubmed_<PMID>.pdf` and place it in `Paper FullText` next to the repository:

```text
parent-folder/
  Paper FullText/
    pubmed_27417033.pdf
  repository/
    tools/oncology-review/
```

Run from the repository root:

```sh
node tools/oncology-review/build.mjs
```

For a different PDF location, use `node tools/oncology-review/build.mjs --fulltext-dir "path/to/PDFs"`.

The build writes `out/oncology-review/onkologie-review.html` and copies available PDFs into `out/oncology-review/papers/`. Summaries are included in the repository. Missing PDFs are reported; summaries remain available without a local PDF link. Each summary states whether it is based on the full text or only the abstract.

Each build replaces `out/oncology-review/`. Keep original PDFs in the separate source folder.

## ZIP for the reviewer

The build does not create the ZIP. After each build, run this PowerShell command from the repository root:

```powershell
Compress-Archive -LiteralPath 'out/oncology-review/onkologie-review.html','out/oncology-review/papers' -DestinationPath 'out/onkologie-review-zum-weitergeben.zip' -Force
```

This command assumes PDFs were supplied and the `papers/` folder exists. Without PDFs, archive only the HTML file.

The reviewer should extract the entire ZIP and open `onkologie-review.html` in a desktop browser. Keep `papers/` next to the HTML file so the PDF links work. Answers can be returned through JSON export or PDF printing; copying the HTML file does not include them.
