#!/usr/bin/env node
// Writes the GitHub release notes for the version in package.json from its CHANGELOG entry.
//   node scripts/release-notes.mjs [--tag v1.2.3] [--out release-notes.md]
// Fails when the entry is missing or empty, or the tag is for another version, so the release workflow
// stops before it builds anything.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// The text under "## [version] - date", up to the next version or the link list at the end.
export function changelogEntry(changelog, version) {
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line === `## [${version}]` || line.startsWith(`## [${version}] `));
  if (start < 0) throw new Error(`CHANGELOG.md has no entry for ${version}. Add "## [${version}] - YYYY-MM-DD" and what changed.`);
  let end = lines.findIndex((line, i) => i > start && (/^## /.test(line) || /^\[[^\]]+\]: /.test(line)));
  if (end < 0) end = lines.length;
  const entry = lines.slice(start + 1, end).join("\n").trim();
  if (!entry.replace(/^#+ .*$/gm, "").trim()) throw new Error(`The CHANGELOG.md entry for ${version} is empty.`);
  return entry;
}

export function releaseNotes(changelog, version, tag = `v${version}`) {
  if (tag !== `v${version}`) throw new Error(`Tag ${tag} doesn't match the version in package.json (${version}).`);
  const compare = changelog.match(new RegExp(`^\\[${version.replace(/[.+]/g, "\\$&")}\\]: (https://\\S+)`, "m"))?.[1];
  return [
    `Meno Charts ${tag} — Native Windows WebView2 Desktop App (Standard Edition & MT5 Bridge Edition) + Web Edition.`,
    changelogEntry(changelog, version),
    ...(compare ? [`**All changes:** ${compare}`] : []),
    "### Code Signing",
    "Free code signing is provided by [SignPath.io](https://signpath.io/), using a certificate by the [SignPath Foundation](https://signpath.org/) (see `docs/CODE-SIGNING-SIGNPATH.md` and `PRIVACY.md`).",
  ].join("\n\n") + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = (name) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const notes = releaseNotes(fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8"), version, option("--tag"));
    const out = option("--out");
    if (out) fs.writeFileSync(out, notes);
    process.stdout.write(notes);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
