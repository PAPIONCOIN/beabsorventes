#!/usr/bin/env node
/**
 * Keep the checked-out source for Git deployments. A file deployment that
 * needs the full tree must identify the same commit as its build.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

if (!existsSync("src/router.tsx") || !existsSync("public/images/brand/banner-lockup.jpg")) {
  const commit = process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  if (!/^[a-f0-9]{40}$/i.test(commit)) {
    throw new Error("A deploy without the full source tree requires a Git commit SHA.");
  }
  const url = `https://codeload.github.com/PAPIONCOIN/beabsorventes/tar.gz/${commit}`;
  execFileSync("bash", [
    "-o", "pipefail", "-c",
    'curl -fsSL --connect-timeout 8 --max-time 60 "$1" | tar xz --strip-components=1',
    "hydrate", url,
  ], { stdio: "inherit" });
}

mkdirSync(".grok", { recursive: true });
writeFileSync(
  ".grok/app-env.json",
  `${JSON.stringify(
    { VITE_AUTH_ENABLED: "false", deploy: { database: false } },
    null,
    2,
  )}\n`,
);

console.log("[hydrate] build source ready");
