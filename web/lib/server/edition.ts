import "server-only";
import { parseEdition, type Edition } from "@/lib/core/edition";
import { commercialMode } from "./credentials";

/** The edition this server runs (NEXUS_EDITION; defaults: "full", or "liquidity" in commercial mode). */
export const currentEdition = (env: NodeJS.ProcessEnv = process.env): Edition => parseEdition(env.NEXUS_EDITION, commercialMode(env));
