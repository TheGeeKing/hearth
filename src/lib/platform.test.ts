import { expect, it } from "vitest";
import { credentialStore } from "./platform";

it("names the credential store of the system it runs on", () => {
  expect(credentialStore("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/130")).toBe("the Windows Credential Manager");
  expect(credentialStore("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toMatch(/keyring/);
  expect(credentialStore("Mozilla/5.0 (Macintosh)")).not.toMatch(/Windows|keyring/);
});
