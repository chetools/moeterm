#!/usr/bin/env bash
# MoeTerm Firebase remaining setup, copy-paste edition.
# Run from the unzipped firebase/ folder (the one containing
# database.rules.json and firebase.json), in bash / zsh / Git Bash.
# Prerequisite: Node.js with npx. The first command opens a browser
# to sign in as the Google account that owns My Project 105.
set -euo pipefail

PROJECT="shining-courage-479517-f3"
FB="npx -y firebase-tools@latest"

test -f database.rules.json || { echo "Run this from the unzipped firebase/ folder."; exit 1; }
test -f firebase.json || { echo "firebase.json not found in this folder."; exit 1; }

$FB login

read -r -p "Teacher User UID (from Authentication > Users): " TEACHER_UID
test -n "$TEACHER_UID" || { echo "No UID entered; aborting."; exit 1; }

echo "== Granting teacher access: /teachers/$TEACHER_UID = true"
$FB database:set "/teachers/$TEACHER_UID" --data true --force --project "$PROJECT"

echo "== Verifying grant"
$FB database:get /teachers --project "$PROJECT"

echo "== Deploying database.rules.json"
$FB deploy --only database --project "$PROJECT"

echo "== Registering Web app 'moeterm' (error here is fine if it already exists)"
$FB apps:create WEB moeterm --project "$PROJECT" || true

echo "== Web app config (paste apiKey and appId into public/firebase-config.js;"
echo "   projectId, authDomain and databaseURL are already filled in there)"
$FB apps:sdkconfig WEB --project "$PROJECT"

echo "Done. Remaining console-only step: Authentication > Settings >"
echo "Authorized domains > add moeterm.stemunleashed.org"
echo "(localhost is authorized by default.)"
