import { describe, expect, it } from "vitest";
import { cleanIPQualityValue, serviceResult } from "./quality-model";

describe("quality-model", () => {
  it("strips raw and serialized ANSI escape sequences from IP quality values", () => {
    expect(cleanIPQualityValue("x1b[43mx1b[37mx1b[1m Business x1b[0m")).toBe("Business");
    expect(cleanIPQualityValue("\u001b[42m\u001b[37m Yes \u001b[0m")).toBe("Yes");
    expect(serviceResult({ name: "Netflix", status: "x1b[42mx1b[37m Yes x1b[0m" })).toEqual({
      label: "已解锁",
      tone: "good",
      unlocked: true,
    });
  });
});
