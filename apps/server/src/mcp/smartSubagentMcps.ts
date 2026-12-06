import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { applyThreadToolOverrides } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

export const SUBAGENT_SMART_MCPS_ENV = "T3CODE_SUBAGENT_SMART_MCPS";

const KEEP_ALL_MCPS_RE =
  /\b(?:all\s+(?:external\s+)?mcps?|all\s+mcp\s+servers?|keep\s+all\s+mcps?|full\s+mcp\s+access)\b/i;

const NO_MCPS_RE = /\b(?:mcps?\s*:\s*none|no\s+external\s+mcps?|without\s+(?:any\s+)?mcps?)\b/i;

const KNOWN_SERVER_PATTERNS: Readonly<Record<string, ReadonlyArray<RegExp>>> = {
  "agentbox-browser": [
    /\bbrowser_(?:navigate|click|snapshot|tabs|hover|press_key|mouse_|select_option|file_upload|handle_dialog|pdf_save|resize|wait_for|close)\b/i,
    /\b(?:playwright|browser)\s+mcp\b/i,
    /\bchrome\s+cdp\b/i,
    /\blive_session\b/i,
    /\b(?:open|use)\s+(?:the\s+)?browser\b/i,
    /\b(?:navigate|log\s*in|sign\s*in)\s+to\b/i,
    /\bweb\s+portal\b/i,
  ],
  "agentbox-browser-school": [
    /\bschool\s+(?:browser|portal)\b/i,
    /\b(?:canvas\s+lms|blackboard|gradescope|coursework)\b/i,
  ],
  azure: [
    /\b(?:azure[-_ ]?mcp|mcp[-_ ]?azure|azmcp)\b/i,
    /\bmcps?\s*[:=][^\n]*\bazure\b/i,
    /\bresource\s+groups?\b/i,
    /\bkey\s*vault\b/i,
    /\bcontainer\s+apps?\b/i,
    /\bazure\s+(?:subscription|portal|cli|container|storage|monitor|functions?|sql|cosmos|app\s+service|aks|vm)\b/i,
  ],
  firecrawl: [
    /\b(?:firecrawl|web\s+scraping|alexandria\s+provider)\b/i,
    /\b(?:scrape|crawl)\s+(?:the\s+)?(?:url|site|page|website|web|pricing|catalog)\b/i,
  ],
  flowstudio: [
    /\bflow[-_ ]?studio\b/i,
    /\bcanvas\s+apps?\b/i,
    /\bpower\s+apps?\b/i,
    /\bpower[-_ ]?automate\b/i,
    /\bpower\s+platform\b/i,
  ],
  "google-analytics": [/\b(?:ga4|google\s+analytics)\b/i, /\banalytics\s+propert(?:y|ies)\b/i],
  "google-search-console": [
    /\b(?:gsc|search\s+console)\b/i,
    /\b(?:indexing\s+issues?|url\s+inspection)\b/i,
    /\b(?:submit|inspect|check|delete)\s+(?:the\s+)?sitemaps?\b/i,
  ],
  "google-workspace": [
    /\b(?:gmail|gdrive|gsheets?|gdocs?)\b/i,
    /\bgoogle\s+(?:workspace|drive|docs?|sheets?|slides?|calendar|tasks?)\b/i,
    /\bspreadsheet\s*id\b/i,
  ],
  groken: [/\bgroken\b/i, /\bgrok\s*(?:bots?|teams?|swarms?|plugins?|routines?)\b/i],
  m365: [
    /\b(?:m365|o365|microsoft\s*365|outlook|sharepoint|onedrive|mailbox|inbox)\b/i,
    /\bteams\s+(?:chat|channel|meeting|message|call|transcript|url)\b/i,
    /\b(?:read|check|search|send|list|fetch)\s+(?:an?\s+|recent\s+)?emails?\b/i,
    /\bemail\s+(?:thread|body|attachment|inbox|reconciliation|message)\b/i,
    /\bgraph\s+api\b/i,
  ],
  "m365-attachment-reader": [
    /\b(?:outlook|mailbox|inbox|freight\s*bills?)\b/i,
    /\b(?:email|outlook|mail|inbox|message)\s+attachments?\b/i,
    /\battachments?\s+(?:from|in|on)\s+(?:outlook|email|inbox|m365)\b/i,
    /\b(?:read_email_attachment|list_email_attachments)\b/i,
    /\b(?:read|check|search|list|fetch)\s+(?:an?\s+|recent\s+)?emails?\b/i,
    /\bemail\s+(?:thread|body|attachment|inbox|reconciliation|message)\b/i,
  ],
  "mac-computer-use": [
    /\b(?:macbook|macos|remote\s+mac|desktop\s+gui)\b/i,
    /\bon\s+(?:the\s+|my\s+)?mac\b/i,
  ],
  netsuite: [/\b(?:netsuite|suiteql|suitetalk|transactionline)\b/i],
  "power-automate": [
    /\b(?:power[-_ ]?automate|flowagent|power\s+platform|dataverse)\b/i,
    /\b(?:pa|cloud|desktop)\s+flows?\b/i,
    /\bconnection\s+references?\b/i,
  ],
  twofa: [
    /\b(?:twofa|2fa|mfa|totp|bitwarden|authenticator)\b/i,
    /\b(?:sms|verification)\s+code\b/i,
    /\b(?:get_login|get_totp_code|get_sms_code)\b/i,
    /\b(?:log\s*in|sign\s*in)\s+to\b/i,
  ],
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Strip CLI paths and Azure DevOps URLs that collide with MCP server names. */
function sanitizeTaskText(text: string): string {
  return text
    .replace(/(?:~|\/home\/[^/\s]+)?\/\.local\/bin\/agentbox-browser\b/gi, " ")
    .replace(/https?:\/\/dev\.azure\.com\S*/gi, " ")
    .replace(/\bdev\.azure\.com\b/gi, " ")
    .replace(/\bazure\s+devops\b/gi, " ");
}

function serverNamePattern(serverName: string): RegExp {
  const normalized = serverName.trim().toLowerCase();
  const body = normalized
    .split(/[-_]+/)
    .filter((part) => part.length > 0)
    .map(escapeRegExp)
    .join("[-_\\s]+");
  return new RegExp(`(?<![a-z0-9_-])(?:mcp[-_])?${body}(?![a-z0-9_-])`, "i");
}

function matchesServer(serverName: string, sanitizedText: string): boolean {
  const normalized = serverName.trim().toLowerCase();
  const known = KNOWN_SERVER_PATTERNS[normalized];
  if (known !== undefined && known.some((pattern) => pattern.test(sanitizedText))) {
    return true;
  }
  // `azure` uses explicit patterns above so bare DevOps/cloud prose doesn't boot `azmcp`.
  if (normalized === "azure") {
    return false;
  }
  return serverNamePattern(serverName).test(sanitizedText);
}

export function isSmartSubagentMcpsEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[SUBAGENT_SMART_MCPS_ENV] === "1";
}

/**
 * Narrow a delegated subagent's enabled user MCP servers to those referenced by
 * its task/title, preserving skills and never re-enabling disabled servers.
 */
export function selectSubagentToolOverrides(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly parentToolOverrides?: ThreadToolOverrides | undefined;
  readonly inheritParentMcpOverrides?: boolean;
  readonly task: string;
  readonly title?: string | undefined;
}): ThreadToolOverrides | undefined {
  const projectSettings = resolveProjectSettings(input.settings, input.projectId).settings;
  const parentMcpOverrides =
    input.inheritParentMcpOverrides === false ? undefined : input.parentToolOverrides?.mcpServers;
  const effectiveParent = applyThreadToolOverrides(
    projectSettings,
    parentMcpOverrides === undefined ? undefined : { mcpServers: parentMcpOverrides },
  );

  const enabledServers = Object.entries(effectiveParent.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name]) => name);

  const baseSkills = input.parentToolOverrides?.skills;
  const unchanged = (): ThreadToolOverrides | undefined => {
    if (parentMcpOverrides === undefined && baseSkills === undefined) return undefined;
    return {
      ...(parentMcpOverrides === undefined ? {} : { mcpServers: { ...parentMcpOverrides } }),
      ...(baseSkills === undefined ? {} : { skills: { ...baseSkills } }),
    };
  };

  if (enabledServers.length === 0) {
    return unchanged();
  }

  const combinedText = [input.title ?? "", input.task].join("\n");
  if (KEEP_ALL_MCPS_RE.test(combinedText)) {
    return unchanged();
  }

  const sanitized = sanitizeTaskText(combinedText);
  const disableAll = NO_MCPS_RE.test(sanitized);

  const nextMcpServers: Record<string, boolean> =
    parentMcpOverrides === undefined ? {} : { ...parentMcpOverrides };
  let disabledCount = 0;

  for (const name of enabledServers) {
    const keep = !disableAll && matchesServer(name, sanitized);
    if (keep) {
      if (input.inheritParentMcpOverrides === false) {
        nextMcpServers[name] = true;
      }
    } else {
      nextMcpServers[name] = false;
      disabledCount += 1;
    }
  }

  if (disabledCount === 0 && input.inheritParentMcpOverrides !== false) {
    return unchanged();
  }

  return {
    ...(Object.keys(nextMcpServers).length === 0 ? {} : { mcpServers: nextMcpServers }),
    ...(baseSkills === undefined ? {} : { skills: { ...baseSkills } }),
  };
}
