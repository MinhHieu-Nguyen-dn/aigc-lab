import { expect, test } from "bun:test";
import { originOf } from "../src/server/runner.ts";

test("originOf keeps scheme, host and path but drops the signed query string", () => {
  expect(originOf("https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/a/b.png?Expires=1&OSSAccessKeyId=x&Signature=y"))
    .toBe("https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/a/b.png");
});

test("originOf returns undefined for a non-URL", () => {
  expect(originOf("not a url")).toBeUndefined();
});
