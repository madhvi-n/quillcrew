import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseJsonObject } from "../json";
import {
  judgeOutputSchema,
  researchEvaluationSchema,
  researchOutputSchema,
  validatorOutputSchema,
  writerOutputSchema,
} from "../schemas";
import { askStructured, StructuredOutputError, type Send } from "../structured";
import { parseScore } from "@studio/shared";

describe("parseJsonObject (port of _parse_json_object)", () => {
  it("reads a fenced block", () => {
    assert.deepEqual(parseJsonObject('```json\n{"a": 1}\n```'), { a: 1 });
  });
  it("falls back to the outermost braces inside prose", () => {
    assert.deepEqual(parseJsonObject('Sure! Here it is: {"a": {"b": 2}} Hope it helps.'), { a: { b: 2 } });
  });
  it("handles an unclosed fence", () => {
    assert.deepEqual(parseJsonObject('```json\n{"a": 1}'), { a: 1 });
  });
  it("rejects empty replies and non-objects", () => {
    assert.throws(() => parseJsonObject("   "), /empty LLM response/);
    assert.throws(() => parseJsonObject("[1, 2]"), /expected a JSON object/);
  });
});

describe("parseScore", () => {
  it("accepts the validator's text and the judge's numbers", () => {
    assert.equal(parseScore("9/10"), 9);
    assert.equal(parseScore("8.5/10"), 8.5);
    assert.equal(parseScore("7,5"), 7.5);
    assert.equal(parseScore(8.7), 8.7);
  });
  it("returns null for anything unusable", () => {
    assert.equal(parseScore("n/a"), null);
    assert.equal(parseScore(42), null);
    assert.equal(parseScore(null), null);
    assert.equal(parseScore(Number.NaN), null);
  });
});

describe("agent output schemas", () => {
  it("computes word count instead of trusting the model", () => {
    const post = writerOutputSchema("en").parse({
      post_content: "  One two three.\nFour  ",
      word_count: "999",
    });
    assert.equal(post.wordCount, 4);
    assert.equal(post.hook, "One two three.");
  });
  it("fails the writer step when there is no post", () => {
    assert.equal(writerOutputSchema("en").safeParse({ post_content: "  " }).success, false);
  });
  it("normalises validator output", () => {
    const v = validatorOutputSchema.parse({
      validation_passed: "true",
      score: "9/10",
      cringe_flags: ["x", 3, ""],
    });
    assert.equal(v.passed, true);
    assert.equal(v.score, 9);
    assert.deepEqual(v.cringeFlags, ["x"]);
    assert.equal(v.verdict, null);
  });
  it("requires the fields the graph routes on", () => {
    assert.equal(validatorOutputSchema.safeParse({ score: 9 }).success, false, "no validation_passed");
    assert.equal(validatorOutputSchema.safeParse({ validation_passed: true, score: "n/a" }).success, false);
    assert.equal(judgeOutputSchema("m").safeParse({ hook_score: 8 }).success, false, "no overall_score");
  });
  it("maps judge criteria from the prompt's snake_case keys", () => {
    const j = judgeOutputSchema("m").parse({ hook_score: 8, tone_match_score: "9", overall_score: 8.4 });
    assert.equal(j.scores.hook, 8);
    assert.equal(j.scores.toneMatch, 9);
    assert.equal(j.scores.clarity, null);
    assert.equal(j.overall, 8.4);
  });
  it("returns no research insights when every list is empty", () => {
    assert.equal(researchOutputSchema.parse({ key_facts: [] }), null);
    assert.deepEqual(researchOutputSchema.parse({ key_facts: ["f"] })?.keyFacts, ["f"]);
  });
  it("reads the research quality gate's verdict", () => {
    const evaluation = researchEvaluationSchema.parse({
      sufficient: false,
      relevance_score: "6/10",
      source_count: 2,
      missing_information: ["recent adoption numbers"],
      feedback: "Too few sources",
    });
    assert.deepEqual(evaluation, {
      sufficient: false,
      relevanceScore: 6,
      sourceCount: 2,
      missingInformation: ["recent adoption numbers"],
      feedback: "Too few sources",
    });
  });
});

describe("askStructured", () => {
  const send = (replies: string[]) => {
    const prompts: string[] = [];
    const fn: Send = async (user) => {
      prompts.push(user);
      return replies.shift() ?? "";
    };
    return { fn, prompts };
  };

  it("returns the first reply when it matches", async () => {
    const { fn, prompts } = send(['{"validation_passed": true, "score": 8}']);
    const reply = await askStructured(validatorOutputSchema, "validator", "task", fn);
    assert.equal(reply.value.score, 8);
    assert.equal(reply.repaired, false);
    assert.equal(prompts.length, 1);
  });

  it("sends the errors back once and uses the corrected reply", async () => {
    const { fn, prompts } = send(['{"score": 8}', '{"validation_passed": false, "score": 8}']);
    const reply = await askStructured(validatorOutputSchema, "validator", "task", fn);
    assert.equal(reply.value.passed, false);
    assert.equal(reply.repaired, true);
    assert.ok(prompts[1]?.startsWith("task\n"), "the repair repeats the task");
    assert.ok(prompts[1]?.includes("validation_passed"), "and names the bad field");
    assert.ok(prompts[1]?.includes('{"score": 8}'), "and quotes the bad reply");
  });

  it("fails after a second bad reply, keeping it for the caller", async () => {
    const { fn, prompts } = send(["not json", "still not json"]);
    await assert.rejects(askStructured(validatorOutputSchema, "validator", "task", fn), (error: unknown) => {
      assert.ok(error instanceof StructuredOutputError);
      assert.equal(error.lastReply, "still not json");
      return true;
    });
    assert.equal(prompts.length, 2);
  });

  it("describes the reply as JSON Schema for response_format", async () => {
    const formats: unknown[] = [];
    await askStructured(judgeOutputSchema("m"), "judge", "task", async (_user, format) => {
      formats.push(format);
      return '{"overall_score": 7}';
    });
    const format = formats[0] as { name: string; schema: { required?: string[] } };
    assert.equal(format.name, "judge");
    assert.deepEqual(format.schema.required, ["overall_score"]);
  });
});
