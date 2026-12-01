// Typed wrappers around the Rust commands in src-tauri/src/auth.rs.
import { invoke } from "@tauri-apps/api/core";

export type HomeserverInfo = {
  homeserver: string;
  login_flows: string[];
  supports_oauth: boolean;
};

export type UserInfo = {
  user_id: string;
  device_id: string;
  homeserver: string;
};

export const checkHomeserver = (server: string) =>
  invoke<HomeserverInfo>("check_homeserver", { server });

export const loginPassword = (server: string, username: string, password: string) =>
  invoke<UserInfo>("login_password", { server, username, password });

export const loginOAuth = (server: string) => invoke<UserInfo>("login_oauth", { server });

export const restoreSession = () => invoke<UserInfo | null>("restore_session");

export const logout = () => invoke<void>("logout");
