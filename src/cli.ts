#!/usr/bin/env node
import {
  cmdApply,
  cmdCleanup,
  cmdConfig,
  cmdDiff,
  cmdDoctor,
  cmdFindings,
  cmdHelp,
  cmdLearn,
  cmdList,
  cmdResume,
  cmdRun,
  cmdStatus,
  cmdVersion,
} from "./runner.ts";
import { QaError, flagBool, parseArgv } from "./util.ts";

async function main(): Promise<number> {
  let args;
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
    case "run":
      return await cmdRun(args);
    case "resume":
      return await cmdResume(args);
    case "status":
      return await cmdStatus(args);
    case "diff":
      return await cmdDiff(args);
    case "apply":
      return await cmdApply(args);
    case "cleanup":
      return await cmdCleanup(args);
    case "findings":
      return await cmdFindings(args);
    case "learn":
      return await cmdLearn(args);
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
    if (process.env.QA_DEBUG) console.error(error);
  }
  process.exitCode = 1;
}
