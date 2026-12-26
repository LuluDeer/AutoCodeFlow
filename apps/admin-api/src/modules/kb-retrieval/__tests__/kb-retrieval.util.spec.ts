import {
  KB_RETRIEVAL_UNREVIEWED_DAYS,
  KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
  MAX_CHUNK_CHARS,
  chunkDocument,
  escapeLikePattern,
  extractQueryTerms,
  makeSnippet,
  reviewDecayFactor,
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

  it("④ reviewDecayFactor：未复审且超 30 天才降权，新写入 / 已复审不降", () => {
    const now = new Date("2026-12-26T00:00:00.000Z");
    const DAY = 24 * 60 * 60 * 1000;
    const daysAgo = (n: number): Date => new Date(now.getTime() - n * DAY);

    // 口径常量本身也要钉住：改系数就等于改检索排序语义。
    expect(KB_RETRIEVAL_UNREVIEWED_DAYS).toBe(30);
    expect(KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR).toBe(0.5);
    expect(KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR).toBeGreaterThan(0);

    // 未复审 + 45 天未改 ⇒ 降权
    expect(reviewDecayFactor(null, daysAgo(45), now)).toBe(
      KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
    );
    // 未复审但新写入 / 刚改过 ⇒ 不降（避免「存量全灭」的反面：新知识被压）
    expect(reviewDecayFactor(null, daysAgo(0), now)).toBe(1);
    expect(reviewDecayFactor(null, daysAgo(29), now)).toBe(1);
    // 边界：正好 30 天仍不降（严格大于才降）
    expect(reviewDecayFactor(null, daysAgo(30), now)).toBe(1);
    expect(reviewDecayFactor(undefined, daysAgo(31), now)).toBe(
      KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
    );
    // 已复审 ⇒ 恒不降（哪怕正文很久没改）
    expect(reviewDecayFactor(daysAgo(200), daysAgo(300), now)).toBe(1);
    // 列缺失 / 非法值 ⇒ 无法证明陈旧，不扣分
    expect(reviewDecayFactor(null, null, now)).toBe(1);
    expect(reviewDecayFactor(null, undefined, now)).toBe(1);
    expect(reviewDecayFactor(null, "not-a-date", now)).toBe(1);
    // SQL 行常把 timestamptz 给成字符串，必须同口径
    expect(reviewDecayFactor(null, daysAgo(40).toISOString(), now)).toBe(
      KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
    );
  });

  it("⑤ makeSnippet：长文围绕命中词截取且带省略标记", () => {
    const text = `${"前".repeat(400)}关键字锚点${"后".repeat(400)}`;
    const snippet = makeSnippet(text, ["关键字锚点"], 120);
    expect(snippet).toContain("关键字锚点");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(122);
  });
});
