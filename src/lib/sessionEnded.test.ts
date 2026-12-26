import { expect, it } from "vitest";
import { backend } from "../test/backend";
import { logout, SESSION_ENDED } from "./api";

const failure = (message: string) => {
  backend({
    logout: () => {
      throw message;
    },
  });
  return logout().catch((e) => e);
};

it("a dead session is reported in plain words", async () => {
  const refused =
    "Could not load the profile: failed to refresh token: Server returned error response: invalid_grant: The provided access grant is invalid, expired, or revoked.";
  expect(await failure(refused)).toBe(SESSION_ENDED);
  expect(await failure("[401 / M_UNKNOWN_TOKEN] Unknown token")).toBe(SESSION_ENDED);
});

it("other failures keep their own words", async () => {
  // The refresh could not reach the server: the session may be fine.
  const offline = "failed to refresh token: request failed";
  expect(await failure(offline)).toBe(offline);
  // A browser sign-in that was refused, not a session that ended.
  const signIn = "Sign-in failed: Server returned error response: invalid_grant";
  expect(await failure(signIn)).toBe(signIn);
});
