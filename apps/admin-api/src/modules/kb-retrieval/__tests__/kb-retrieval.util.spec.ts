import {
  MAX_CHUNK_CHARS,
  chunkDocument,
  escapeLikePattern,
  extractQueryTerms,
  makeSnippet,
  scoreChunk,
} from "../kb-retrieval.util";

describe("kb-retrieval 纯函数冒烟", () => {
  it("① chunkDocument：按空行切分、跳过纯空白、精确 slice 偏移可回验", () => {
    const content =
      "第一段：报销流程。\n\n   \n\t\r\n第二段：退款政策说明。\r\n\r\n第三段尾部";
    const chunks = chunkDocument(content);

    expect(chunks).toHaveLength(3);
    expect(chunks.map((c) => c.ordinal)).toEqual([1, 2, 3]);
    for (const chunk of chunks) {
      expect(content.slice(chunk.startOffset, chunk.endOffset)).toBe(
        chunk.text,
      );
      expect(chunk.text.trim().length).toBeGreaterThan(0);
    }
    expect(chunks[0].text).toBe("第一段：报销流程。");
    expect(chunks[1].text).toBe("第二段：退款政策说明。");
    expect(chunks[2].text).toBe("第三段尾部");
    expect(chunkDocument("   \n\n\t  \n")).toEqual([]);
  });

  it("② chunkDocument：超长段落拆分为 ≤2000 字小块且不切断代理对", () => {
    const longLine = "a".repeat(1998) + "😀" + "b".repeat(2005);
    const content = `${"首".repeat(2100)}\n${longLine}\n\n尾段`;
    const chunks = chunkDocument(content);

    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
      expect(content.slice(chunk.startOffset, chunk.endOffset)).toBe(
        chunk.text,
      );
      // 首字符不能是孤立低代理项，尾字符不能是孤立高代理项
      const first = chunk.text.charCodeAt(0);
      const last = chunk.text.charCodeAt(chunk.text.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(chunks[chunks.length - 1].text).toBe("尾段");
  });

  it("③ extractQueryTerms / scoreChunk：中文 2-gram 与英文分词命中评分", () => {
    const terms = extractQueryTerms("报销 流程 refund policy");
    expect(terms).toEqual(expect.arrayContaining(["报销", "refund", "policy"]));
    expect(extractQueryTerms("报销流程")).toEqual(
      expect.arrayContaining(["报销", "销流", "流程"]),
    );
    expect(extractQueryTerms("   ")).toEqual([]);

    const high = scoreChunk(
      "报销流程需要先提交发票，报销审批后打款。",
      "报销政策",
      terms,
    );
    const low = scoreChunk("会议室预订规则说明。", "会议室", terms);
    expect(high).toBeGreaterThan(low);
    expect(low).toBe(0);
    expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
  });

  it("④ makeSnippet：长文围绕命中词截取且带省略标记", () => {
    const text = `${"前".repeat(400)}关键字锚点${"后".repeat(400)}`;
    const snippet = makeSnippet(text, ["关键字锚点"], 120);
    expect(snippet).toContain("关键字锚点");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(122);
  });
});
