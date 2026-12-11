import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AiService } from "../../ai/ai.service";
import type { EmployeeLocalFileAccessService } from "./employee-local-file-access.service";
import { EmployeeLocalFileAnalysis } from "./employee-local-file-analysis";

const user = { id: 42 } as AuthUser;
const response = {
  content: "  result  ",
  model: "fixture",
  usage: { tokensIn: 7, tokensOut: 2 },
};

function setup() {
  const consumeForUse = jest
    .fn()
    .mockResolvedValue({ personaPrompt: "Read carefully." });
  const chatMultimodal = jest.fn().mockResolvedValue(response);
  const analysis = new EmployeeLocalFileAnalysis(
    { consumeForUse } as unknown as EmployeeLocalFileAccessService,
    { chatMultimodal } as unknown as AiService,
  );
  const ask = (text = "Quarterly total: 24", question = " Total? ") =>
    analysis.answer("ticket", user, "node", "fixture-proof", question, text);
  return { consumeForUse, chatMultimodal, ask };
}

describe("EmployeeLocalFileAnalysis", () => {
  it("consumes consent before sending one text question to the configured route", async () => {
    const { consumeForUse, chatMultimodal, ask } = setup();
    await expect(ask()).resolves.toEqual({ answer: "result" });
    expect(consumeForUse).toHaveBeenCalledWith(
      "ticket",
      user,
      "node",
      "fixture-proof",
    );
    expect(consumeForUse.mock.invocationCallOrder[0]).toBeLessThan(
      chatMultimodal.mock.invocationCallOrder[0],
    );
    expect(chatMultimodal).toHaveBeenCalledTimes(1);
    expect(chatMultimodal).toHaveBeenCalledWith({
      purpose: "agent",
      maxTokens: 1500,
      messages: [
        { role: "system", content: expect.stringContaining("Read carefully.") },
        {
          role: "user",
          content: JSON.stringify({
            question: "Total?",
            fileText: "Quarterly total: 24",
          }),
        },
      ],
    });
  });

  it("does not send text if the ticket cannot be consumed", async () => {
    const { consumeForUse, chatMultimodal, ask } = setup();
    const failure = new Error("not authorized");
    consumeForUse.mockRejectedValue(failure);
    await expect(ask()).rejects.toBe(failure);
    expect(chatMultimodal).not.toHaveBeenCalled();
  });

  it.each(["a\0b", "界".repeat(5_462)])(
    "rejects invalid file text before consuming",
    async (text) => {
      const { consumeForUse, chatMultimodal, ask } = setup();
      await expect(ask(text)).rejects.toMatchObject({
        errorCode: "VALIDATION_FAILED_NO_DETAIL",
      });
      expect(consumeForUse).not.toHaveBeenCalled();
      expect(chatMultimodal).not.toHaveBeenCalled();
    },
  );

  it("fails with a fixed error when the provider returns an error or a tool call", async () => {
    const { chatMultimodal, ask } = setup();
    chatMultimodal.mockRejectedValueOnce(
      new Error("provider echoed file text"),
    );
    chatMultimodal.mockResolvedValueOnce({
      ...response,
      toolCalls: [{ id: "tool" }],
    });
    await expect(ask()).rejects.toMatchObject({
      errorCode: "DEPENDENCY_UNAVAILABLE",
    });
    await expect(ask()).rejects.toMatchObject({
      errorCode: "DEPENDENCY_UNAVAILABLE",
    });
    expect(chatMultimodal).toHaveBeenCalledTimes(2);
  });
});
