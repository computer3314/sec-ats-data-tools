# sec-ats-data-tools

MCP server providing SEC EDGAR filings (10-K / 10-Q / 8-K) and multi-ATS job postings (Greenhouse, Lever, Ashby, Workable) from official public APIs, in a unified schema.

Tools:
- `sec_filings` — recent filings for tickers/CIKs, optional only-new filtering
- `ats_jobs` — job postings across supported ATS platforms

Zero dependencies, Node >= 18. Run with `npm start` (stdio) or `npm run start:http`.
