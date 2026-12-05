// `npm run test:dialects`: the integration suite on every dialect (see
// src/tests/fixtures/databases.ts). A config file rather than an inline
// `SE_TEST_DIALECTS=all` so the script also works in Windows shells.
process.env.SE_TEST_DIALECTS = process.env.SE_TEST_DIALECTS || "all";
module.exports = require("./.mocharc.json");
