import { describe, expect, it } from "vitest";

import {
  mailConfigurationProblems,
  MailNotConfiguredError,
  mailProvider,
  sendMail,
} from "./transport";

describe("outgoing mail (decision 0034 §9)", () => {
  it("picks Resend, SMTP or none from the environment", () => {
    expect(mailProvider({})).toBeNull();
    expect(mailProvider({ AUTH_RESEND_KEY: " " })).toBeNull();
    expect(mailProvider({ AUTH_RESEND_KEY: "re_test" })).toBe("resend");
    expect(mailProvider({ SMTP_CONNECTION_URL: "smtp://mail.example.com" })).toBe("smtp");
  });

  it("names what is wrong with the configuration", () => {
    expect(mailConfigurationProblems({})).toEqual([]);
    expect(
      mailConfigurationProblems({
        SMTP_CONNECTION_URL: "smtps://user:pass@mail.example.com:465",
        EMAIL_FROM: "hypequery <no-reply@example.com>",
      }),
    ).toEqual([]);
    expect(mailConfigurationProblems({ SMTP_CONNECTION_URL: "smtp://mail.example.com" })).toEqual([
      "EMAIL_FROM is required when mail is configured.",
    ]);
    expect(
      mailConfigurationProblems({
        SMTP_CONNECTION_URL: "https://mail.example.com",
        EMAIL_FROM: "a@example.com",
      }),
    ).toEqual(["SMTP_CONNECTION_URL must be an smtp:// or smtps:// URL."]);
    expect(
      mailConfigurationProblems({
        SMTP_CONNECTION_URL: "smtp://mail.example.com",
        AUTH_RESEND_KEY: "re_test",
        EMAIL_FROM: "a@example.com",
      }),
    ).toEqual(["Configure one mail provider: AUTH_RESEND_KEY or SMTP_CONNECTION_URL."]);
  });

  it("refuses to send on an instance without mail", async () => {
    await expect(sendMail({ to: "a@example.com", subject: "s", text: "t" }, {})).rejects.toThrow(
      MailNotConfiguredError,
    );
  });
});
