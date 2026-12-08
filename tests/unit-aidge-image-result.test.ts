/** Unit tests: reading an image task result in the shape the live service returns and the documented one. */
import { describe, expect, test } from "bun:test";
import { extractResults, extractTextAreas } from "../src/server/translation-image-result.ts";

const fileUrl = "http://results.example.com/out.jpg?Signature=x";
const expected = { language: "en", fileUrl };
const areas = [{ source: "~铃铃铃", translated: "~Ring Ring Ring~" }];

describe("image task result", () => {
  test("live shape: a JSON string in Data.Result with camelCase keys", () => {
    const data = {
      Status: "COMPLETED",
      Result: JSON.stringify({
        genFiles: [{
          editInfo: { textAreas: [{ content: "~铃铃铃", texts: [{ valid: true, language: "en", value: "~Ring Ring Ring~" }] }] },
          resultList: [{ fileUrl, language: "en" }],
        }],
        resultList: [{ fileUrl, language: "en" }],
      }),
    };
    expect(extractResults(data)).toEqual([expected]);
    expect(extractTextAreas(data, "zh", "en")).toEqual(areas);
  });

  test("documented shape: PascalCase fields directly in Data, per-file lists as fallback", () => {
    const data = {
      Status: "COMPLETED",
      GenFiles: [{
        EditInfo: { TextAreas: [{ Content: "~铃铃铃", Texts: [{ Valid: true, Language: "en", Value: "~Ring Ring Ring~" }] }] },
        ResultList: [{ FileUrl: fileUrl, Language: "en" }],
      }],
    };
    expect(extractResults(data)).toEqual([expected]);
    expect(extractTextAreas(data, "zh", "en")).toEqual(areas);
  });

  test("non-http links are dropped", () => {
    expect(extractResults({ ResultList: [{ Language: "en", FileUrl: "file:///etc/hosts" }] })).toEqual([]);
  });
});
