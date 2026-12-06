import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveAgentTools } from "./resolveAgentTools.ts";
import {
  isSmartSubagentMcpsEnabled,
  selectSubagentToolOverrides,
  SUBAGENT_SMART_MCPS_ENV,
} from "./smartSubagentMcps.ts";

const evivaProjectId = ProjectId.make("project-eviva");
const schoolProjectId = ProjectId.make("project-school");

const stdio = (command: string) => ({
  type: "stdio" as const,
  command,
  args: [] as string[],
  env: [],
});

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    "agentbox-browser": { enabled: true, transport: stdio("agentbox-mcp-browser") },
    "agentbox-browser-school": { enabled: false, transport: stdio("agentbox-mcp-browser-school") },
    azure: { enabled: false, transport: stdio("agentbox-mcp-azure") },
    firecrawl: {
      enabled: true,
      transport: { type: "http", url: "https://mcp.firecrawl.dev/v2/mcp", headers: [] },
    },
    flowstudio: { enabled: false, transport: stdio("agentbox-mcp-flowstudio") },
    "google-analytics": { enabled: true, transport: stdio("agentbox-mcp-ga4") },
    "google-search-console": { enabled: true, transport: stdio("agentbox-mcp-gsc") },
    "google-workspace": { enabled: false, transport: stdio("agentbox-mcp-google-workspace") },
    groken: { enabled: true, transport: stdio("agentbox-mcp-groken") },
    m365: { enabled: false, transport: stdio("agentbox-mcp-m365") },
    "m365-attachment-reader": {
      enabled: true,
      transport: stdio("agentbox-mcp-m365-attachment-reader"),
    },
    "mac-computer-use": { enabled: true, transport: stdio("agentbox-mcp-mac-cu") },
    netsuite: { enabled: true, transport: stdio("agentbox-mcp-netsuite") },
    "power-automate": { enabled: true, transport: stdio("agentbox-mcp-power-automate") },
    twofa: { enabled: true, transport: stdio("twofa-mcp") },
    "stripe-billing": { enabled: true, transport: stdio("stripe-mcp") },
  },
  projectSettingsOverrides: {
    [evivaProjectId]: {
      mcpServers: {
        azure: { enabled: true },
        flowstudio: { enabled: true },
        "google-workspace": { enabled: true },
        m365: { enabled: true },
      },
    },
    [schoolProjectId]: {
      mcpServers: {
        "agentbox-browser-school": { enabled: true },
      },
    },
  },
} satisfies ServerSettings;

const enabledNames = (
  projectId: ProjectId | null,
  task: string,
  options?: {
    readonly title?: string;
    readonly parentToolOverrides?: ThreadToolOverrides;
    readonly inheritParentMcpOverrides?: boolean;
  },
) => {
  const overrides = selectSubagentToolOverrides({
    settings,
    projectId,
    task,
    ...options,
  });
  return resolveAgentTools(settings, projectId, overrides).servers.map((server) => server.name);
};

describe("smartSubagentMcps", () => {
  it("is opt-in via T3CODE_SUBAGENT_SMART_MCPS=1", () => {
    expect(isSmartSubagentMcpsEnabled({})).toBe(false);
    expect(isSmartSubagentMcpsEnabled({ [SUBAGENT_SMART_MCPS_ENV]: "0" })).toBe(false);
    expect(isSmartSubagentMcpsEnabled({ [SUBAGENT_SMART_MCPS_ENV]: "1" })).toBe(true);
  });

  it("gives coding, PR review, and local Playwright audit subagents zero external MCPs", () => {
    expect(
      enabledNames(
        evivaProjectId,
        "Fix CSS alignment on the PO table in supply-planning, run pytest, and open a PR on https://dev.azure.com/eviva-us/Eviva/_git/supply-planning (Azure DevOps).",
      ),
    ).toEqual([]);

    expect(
      enabledNames(
        evivaProjectId,
        "Run the UI audit via ~/.local/bin/agentbox-browser python3 audit.py in light/dark modes, check keyboard key events, file attachments upload dialog, and sitemap.xml routing.",
      ),
    ).toEqual([]);
  });

  it("enables only the MCPs relevant to the task and title", () => {
    expect(
      enabledNames(
        evivaProjectId,
        "Query NetSuite SuiteQL for open freight bills from Home City and cross-check against Outlook inbox attachments.",
      ),
    ).toEqual(["m365", "m365-attachment-reader", "netsuite"]);

    expect(
      enabledNames(
        evivaProjectId,
        "Inspect the Power Automate flow runs in Flow Studio and verify the Azure Key Vault secret names.",
      ),
    ).toEqual(["azure", "flowstudio", "power-automate"]);

    expect(
      enabledNames(
        evivaProjectId,
        "Open the carrier web portal, sign in to the account with Bitwarden credentials and SMS code, and download the invoice.",
      ),
    ).toEqual(["agentbox-browser", "twofa"]);

    expect(
      enabledNames(
        evivaProjectId,
        "Pull GA4 traffic and Google Search Console indexing issues, then write a summary into Google Sheets.",
      ),
    ).toEqual(["google-analytics", "google-search-console", "google-workspace"]);

    expect(
      enabledNames(evivaProjectId, "Scrape pricing from the vendor catalog using Firecrawl."),
    ).toEqual(["firecrawl"]);

    expect(enabledNames(evivaProjectId, "Ask the Grok Bot team to review the draft.")).toEqual([
      "groken",
    ]);

    expect(
      enabledNames(evivaProjectId, "Check the remote Mac desktop GUI and click Save."),
    ).toEqual(["mac-computer-use"]);

    expect(
      enabledNames(evivaProjectId, "Reconcile refunds in Stripe Billing for last month."),
    ).toEqual(["stripe-billing"]);

    expect(
      enabledNames(evivaProjectId, "Inspect the invoice totals.", {
        title: "NetSuite PO check",
      }),
    ).toEqual(["netsuite"]);
  });

  it("never enables servers disabled in global or project settings", () => {
    expect(enabledNames(evivaProjectId, "Check Canvas LMS in agentbox-browser-school.")).toEqual(
      [],
    );

    expect(enabledNames(schoolProjectId, "Check Canvas LMS in agentbox-browser-school.")).toEqual([
      "agentbox-browser-school",
    ]);
  });

  it("honors explicit escape hatches and preserves parent skills and disables", () => {
    const parentOverrides: ThreadToolOverrides = {
      mcpServers: { groken: false },
      skills: { "grill-me": false },
    };

    const allOverrides = selectSubagentToolOverrides({
      settings,
      projectId: evivaProjectId,
      parentToolOverrides: parentOverrides,
      task: "Investigate the vendor discrepancy with all mcps available.",
    });
    expect(allOverrides?.skills).toEqual({ "grill-me": false });
    const allServers = resolveAgentTools(settings, evivaProjectId, allOverrides).servers.map(
      (server) => server.name,
    );
    expect(allServers).toContain("netsuite");
    expect(allServers).toContain("m365");
    expect(allServers).not.toContain("groken");

    expect(
      enabledNames(evivaProjectId, "Read NetSuite docs; MCP: none", {
        parentToolOverrides: parentOverrides,
      }),
    ).toEqual([]);

    const narrowed = selectSubagentToolOverrides({
      settings,
      projectId: evivaProjectId,
      parentToolOverrides: parentOverrides,
      task: "Query NetSuite and ask Grok Bot.",
    });
    expect(narrowed?.skills).toEqual({ "grill-me": false });
    expect(
      resolveAgentTools(settings, evivaProjectId, narrowed).servers.map((server) => server.name),
    ).toEqual(["netsuite"]);
  });

  it("allows nested subagents to select project-enabled MCPs even when the parent subagent was narrowed", () => {
    const narrowedParent: ThreadToolOverrides = {
      mcpServers: { netsuite: false, m365: false },
      skills: { "grill-me": false },
    };
    const grandchild = selectSubagentToolOverrides({
      settings,
      projectId: evivaProjectId,
      parentToolOverrides: narrowedParent,
      inheritParentMcpOverrides: false,
      task: "Query NetSuite for invoice #42.",
    });
    expect(grandchild?.skills).toEqual({ "grill-me": false });
    expect(
      resolveAgentTools(settings, evivaProjectId, grandchild).servers.map((server) => server.name),
    ).toEqual(["netsuite"]);
  });
});
