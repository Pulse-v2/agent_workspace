import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { AgentError } from "../agent/errors.js";
import { actionFromResponse, mapOpenAIError, toFunctionTools } from "./openai.js";
import type { ToolSpec } from "./types.js";

const objectTool: ToolSpec = {
  name: "search_documents", description: "Search.", requires_approval: false,
  input_schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const unionTool: ToolSpec = {
  name: "analyze_csv", description: "Analyze.", requires_approval: false,
  input_schema: { oneOf: [{ type: "object", properties: { operation: { const: "summary" } } }] },
};
const approvalTool: ToolSpec = { ...objectTool, name: "save_report", description: "Save.", requires_approval: true };

describe("toFunctionTools", () => {
  it("passes object schemas through and wraps other schemas in { input }", () => {
    const { tools, wrapped } = toFunctionTools([objectTool, unionTool, approvalTool]);
    expect(tools[0]).toMatchObject({ type: "function", name: "search_documents", strict: false, parameters: { type: "object", required: ["query"] } });
    expect(tools[0]!.parameters).not.toHaveProperty("$schema");
    expect(tools[1]!.parameters).toEqual({
      type: "object", properties: { input: unionTool.input_schema }, required: ["input"], additionalProperties: false,
    });
    expect([...wrapped]).toEqual(["analyze_csv"]);
    expect(tools[2]!.description).toContain("approval");
  });
});

/** Response output items as the SDK returns them (only the fields the mapper reads). */
const items = (...list: Array<{ type: string; name?: string; arguments?: string }>) => list;

describe("actionFromResponse", () => {
  const wrapped = new Set(["analyze_csv"]);

  it("maps the first function call to a tool call", () => {
    const action = actionFromResponse(items(
      { type: "reasoning" },
      { type: "function_call", name: "search_documents", arguments: "{\"query\":\"APAC\"}" },
      { type: "function_call", name: "calculate", arguments: "{}" },
    ), "", wrapped);
    expect(action).toEqual({ type: "tool_call", tool_name: "search_documents", arguments_json: "{\"query\":\"APAC\"}", answer: null });
  });

  it("unwraps arguments of wrapped tools", () => {
    const action = actionFromResponse(items({ type: "function_call", name: "analyze_csv", arguments: "{\"input\":{\"operation\":\"summary\"}}" }), "", wrapped);
    expect(JSON.parse(action.arguments_json!)).toEqual({ operation: "summary" });
  });

  it("passes invalid arguments through for the engine to reject", () => {
    const action = actionFromResponse(items({ type: "function_call", name: "analyze_csv", arguments: "{oops" }), "", wrapped);
    expect(action.arguments_json).toBe("{oops");
  });

  it("returns the text output as the final answer when no function is called", () => {
    expect(actionFromResponse([{ type: "message" }], "  EMEA grew fastest.  ", wrapped))
      .toEqual({ type: "final_answer", tool_name: null, arguments_json: null, answer: "EMEA grew fastest." });
  });

  it("rejects an empty response as retryable invalid output", () => {
    expect(() => actionFromResponse([{ type: "message" }], " ", wrapped)).toThrow(AgentError);
    try { actionFromResponse([], "", wrapped); } catch (error) {
      expect(error).toMatchObject({ code: "invalid_model_output", retryable: true });
    }
  });
});

const headers = new Headers();

function mapped(error: unknown) {
  const result = mapOpenAIError(error);
  expect(result).toBeInstanceOf(AgentError);
  return result as AgentError;
}

describe("mapOpenAIError", () => {
  it("retries rate limits, timeouts, connection and server errors", () => {
    expect(mapped(new OpenAI.RateLimitError(429, {}, "slow down", headers))).toMatchObject({ code: "provider_rate_limited", retryable: true });
    expect(mapped(new OpenAI.APIConnectionTimeoutError())).toMatchObject({ code: "provider_timeout", retryable: true });
    expect(mapped(new OpenAI.APIConnectionError({ message: "down" }))).toMatchObject({ code: "provider_unavailable", retryable: true });
    expect(mapped(new OpenAI.InternalServerError(500, {}, "oops", headers))).toMatchObject({ code: "provider_unavailable", retryable: true });
  });

  it("does not retry credential, quota, or request errors", () => {
    expect(mapped(new OpenAI.AuthenticationError(401, {}, "bad key sk-123", headers))).toMatchObject({ code: "provider_auth_failed", retryable: false });
    expect(mapped(new OpenAI.RateLimitError(429, { code: "insufficient_quota" }, "quota", headers))).toMatchObject({ code: "provider_request_rejected", retryable: false });
    expect(mapped(new OpenAI.BadRequestError(400, {}, "bad", headers))).toMatchObject({ code: "provider_request_rejected", retryable: false });
  });

  it("uses safe messages that never echo provider error text", () => {
    expect(mapped(new OpenAI.AuthenticationError(401, {}, "bad key sk-123", headers)).message).not.toContain("sk-123");
  });

  it("passes through user aborts and unknown errors unchanged", () => {
    const abort = new OpenAI.APIUserAbortError();
    expect(mapOpenAIError(abort)).toBe(abort);
    const unknown = new Error("other");
    expect(mapOpenAIError(unknown)).toBe(unknown);
  });
});
