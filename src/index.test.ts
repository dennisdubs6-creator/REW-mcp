import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./index.js";

describe("MCP server integration (in-memory transport)", () => {
  it("lists all 61 tools, 4 guided prompts, and 2 resources and executes offline ingest + analyze_room end-to-end", async () => {
    const { server } = createServer({ baseUrl: "http://127.0.0.1:4735" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const tools = await client.listTools();
      expect(tools.tools.length).toBe(61);

      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name).sort()).toEqual([
        "calibration_session",
        "glm_audit",
        "placement_optimization",
        "subwoofer_alignment",
      ]);

      const resources = await client.listResources();
      expect(resources.resources.map((r) => r.uri).sort()).toEqual([
        "rew://measurements/offline",
        "rew://optimization/sessions",
      ]);

      // Call ingest_measurement over MCP protocol
      const rows = ["* Freq(Hz) SPL(dB)"];
      for (let i = 0; i <= 240; i++) {
        const f = 20 * Math.pow(2, i / 24);
        const peak = 9 / (1 + Math.pow((f / 53.3 - 53.3 / f) * 8, 2));
        rows.push(`${f.toFixed(2)}\t${(75 + peak).toFixed(2)}`);
      }
      const ingestRes = await client.callTool({
        name: "ingest_measurement",
        arguments: { text: rows.join("\n"), title: "MCP Smoke L", speakerId: "L" },
      });
      expect(ingestRes.isError).not.toBe(true);
      const ingested = JSON.parse(
        (ingestRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(ingested.id).toBe("local_1");

      // Call analyze_room over MCP protocol
      const roomRes = await client.callTool({
        name: "analyze_room",
        arguments: {
          measurement: ingested.id,
          roomDimensionsM: { length_m: 3.22, width_m: 2.58, height_m: 2.2 },
          rt60Seconds: 0.12,
        },
      });
      expect(roomRes.isError).not.toBe(true);
      const diag = JSON.parse(
        (roomRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(diag.prioritized_issues.some((i: { category: string }) => i.category === "modal_peak")).toBe(
        true,
      );

      // Verify offline resource now lists the measurement
      const resRead = await client.readResource({ uri: "rew://measurements/offline" });
      const items = JSON.parse(
        (resRead.contents[0] as { text: string }).text,
      );
      expect(items).toHaveLength(1);
      expect(items[0].title).toBe("MCP Smoke L");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
