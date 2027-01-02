// MT-009 regression: Teacher Sign In button must submit the login form.
// The sign-in handler is registered only as a form submit listener, so a
// type="button" Sign In button never fires Firebase Auth.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const roster = readFileSync(join(here, "..", "roster.html"), "utf8") + readFileSync(join(here, "..", "roster", "roster-app.js"), "utf8") + readFileSync(join(here, "..", "roster", "roster-early.js"), "utf8") + readFileSync(join(here, "..", "roster", "roster.css"), "utf8"); // MT-011 split: roster code moved to build/roster/*
let fails = 0;
const ok = (name, cond) => { console.log((cond ? "PASS " : "FAIL ") + name); if (!cond) fails++; };
ok("loginBtn is type=submit", /<button[^>]*type="submit"[^>]*id="loginBtn"/.test(roster) || /<button[^>]*id="loginBtn"[^>]*type="submit"/.test(roster));
ok("loginBtn is not type=button", !/<button[^>]*id="loginBtn"[^>]*type="button"/.test(roster));
ok("form submit handler calls signInWithEmailAndPassword", /getElementById\("login"\)\.addEventListener\("submit"/.test(roster) && roster.includes("signInWithEmailAndPassword"));
process.exit(fails ? 1 : 0);
