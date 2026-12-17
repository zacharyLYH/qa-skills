#!/usr/bin/env node
import {
  cmdApply,
  cmdCleanup,
  cmdConfig,
  cmdDiff,
  cmdDoctor,
  cmdHelp,
  cmdInflight,
  cmdInit,
  cmdKill,
  cmdList,
  cmdRun,
  cmdStatus,
  cmdVersion,
} from "./runner.ts";
import { QaError, flagBool, parseArgv } from "./util.ts";

async function main(): Promise<number> {
  let args: ReturnType<typeof parseArgv>;
  try {
    args = parseArgv(process.argv.slice(2));
  } catch (error) {
    if (error instanceof QaError) {
      console.error(`qa: ${error.message}`);
      return 2;
    }
    throw error;
  }

  if (flagBool(args, "version")) return cmdVersion();
  if (!args.command || flagBool(args, "help") || args.command === "help") return cmdHelp();

  switch (args.command) {
    case "list":
    case "ls":
      return await cmdList(args);
    case "doctor":
      return await cmdDoctor(args);
    case "init":
      return await cmdInit(args);
    case "run":
      return await cmdRun(args);
    case "status":
      return await cmdStatus(args);
    case "inflight":
      return await cmdInflight(args);
    case "kill":
      return await cmdKill(args);
    case "diff":
      return await cmdDiff(args);
    case "apply":
      return await cmdApply(args);
    case "cleanup":
      return await cmdCleanup(args);
    case "config":
      return await cmdConfig(args);
    default:
      console.error(`qa: unknown command "${args.command}". Try: qa help`);
      return 2;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof QaError) {
    console.error(`qa: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
