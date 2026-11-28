import { describe, expect, it } from "vitest";
import { csvCell } from "./admin-query.service";

describe("ledger CSV escaping", () => {
  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(csvCell("+919999999999")).toBe("'+919999999999");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@cmd")).toBe("'@cmd");
  });

  it("includes tab and CR in formula guard - starts with apostrophe and no leading tab/CR", () => {
    const tabResult = csvCell("\thello");
    const crResult = csvCell("\rhello");
    // Each must come out starting with an apostrophe
    expect(tabResult).match(/^'/);
    expect(crResult).match(/^'/);
    // The leading tab/CR should not be present in the output
    expect(tabResult).not.toMatch(/\t/);
    expect(crResult).not.toMatch(/\r/);
  });

  it("quotes commas, quotes and newlines", () => {
    expect(csvCell('Hello, "world"')).toBe('"Hello, ""world"""');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
  });

  it("leaves ordinary values alone", () => {
    expect(csvCell("Shipping RATI-123")).toBe("Shipping RATI-123");
    expect(csvCell(8900)).toBe("8900");
    expect(csvCell(null)).toBe("");
  });
});
