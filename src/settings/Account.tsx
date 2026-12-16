// Settings page: the public name and picture, the password, and signing out.
import { createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ownAccount,
  removeOwnAvatar,
  setOwnAvatar,
  setOwnName,
  type OwnAccount,
  type UserInfo,
} from "../lib/api";
import { UserAvatar } from "../Avatar";
import { loadOwnProfile, ownProfile, ownProfileChanged } from "../lib/ownProfile";
import { localpart } from "../lib/people";
import { Async, useAction } from "../ui";
import ChangePassword from "./ChangePassword";

/** A picture picked but not saved yet. */
type Picked = { file: File; url: string };

function ProfileEditor(props: { userId: string; allowed: OwnAccount }) {
  const profile = () => ownProfile(props.userId);
  const load = useAction();
  const picture = useAction();
  const name = useAction();
  const [picked, setPicked] = createSignal<Picked | null>(null);
  const [typed, setTyped] = createSignal<string | null>(null);
  let picker!: HTMLInputElement;
  let shownUrl: string | undefined;

  onSettled(() => {
    void load.run(() => loadOwnProfile(props.userId));
  });
  onCleanup(() => shownUrl && URL.revokeObjectURL(shownUrl));

  const savedName = () => profile()?.name ?? "";
  const changed = () => typed() !== null && typed()!.trim() !== savedName();

  function pick(file: File | undefined) {
    if (file && !file.type.startsWith("image/")) {
      picture.setError("Pick an image file.");
      return;
    }
    picture.setError("");
    if (shownUrl) URL.revokeObjectURL(shownUrl);
    shownUrl = file && URL.createObjectURL(file);
    setPicked(file ? { file, url: shownUrl! } : null);
  }

  async function savePicture(file: File) {
    const userId = props.userId;
    const avatar = await picture.run(() => setOwnAvatar(file));
    if (avatar === undefined) return;
    ownProfileChanged(userId, { avatar });
    pick(undefined);
  }

  async function removePicture() {
    const userId = props.userId;
    const done = await picture.run(async () => {
      await removeOwnAvatar();
      return true;
    });
    if (done) ownProfileChanged(userId, { avatar: null });
  }

  async function saveName() {
    const userId = props.userId;
    const saved = await name.run(() => setOwnName(typed() ?? ""));
    // Null is a name too: the one that was removed.
    if (saved === undefined) return;
    ownProfileChanged(userId, { name: saved });
    setTyped(null);
  }

  return (
    <>
      <div class="account-card">
        <Show
          when={picked()}
          fallback={
            <UserAvatar userId={props.userId} name={profile()?.name} src={profile()?.avatar ?? null} size={72} />
          }
        >
          {(p) => <img class="picture-preview" src={p().url} alt="The picture you picked" />}
        </Show>
        <div class="account-card-text">
          <strong>{profile()?.name || localpart(props.userId)}</strong>
          <div class="muted">{props.userId}</div>
          <Show when={props.allowed.can_change_avatar}>
            <div class="settings-row">
              <input
                ref={picker}
                type="file"
                accept="image/*"
                hidden
                aria-label="Profile picture"
                onChange={(e) => {
                  pick(e.currentTarget.files?.[0]);
                  e.currentTarget.value = "";
                }}
              />
              <Show
                when={picked()}
                fallback={
                  <>
                    <button type="button" disabled={picture.busy()} onClick={() => picker.click()}>
                      Change picture
                    </button>
                    <Show when={profile()?.avatar}>
                      <button type="button" class="link" disabled={picture.busy()} onClick={removePicture}>
                        Remove picture
                      </button>
                    </Show>
                  </>
                }
              >
                {(p) => (
                  <>
                    <button
                      type="button"
                      class="primary"
                      disabled={picture.busy()}
                      onClick={() => savePicture(p().file)}
                    >
                      {picture.busy() ? "Saving…" : "Save picture"}
                    </button>
                    <button type="button" class="link" disabled={picture.busy()} onClick={() => pick(undefined)}>
                      Cancel
                    </button>
                  </>
                )}
              </Show>
            </div>
          </Show>
        </div>
      </div>
      <Show when={picture.error()}>
        <p class="error small">{picture.error()}</p>
      </Show>
      <Show when={load.error()}>
        <p class="error small">Could not load your profile: {load.error()}</p>
      </Show>
      <form
        class="account-name"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed()) void saveName();
        }}
      >
        <label class="profile-field">
          <span class="profile-label">Display name</span>
          <input
            value={typed() ?? savedName()}
            placeholder={localpart(props.userId)}
            maxlength={255}
            disabled={!props.allowed.can_change_name || name.busy()}
            onInput={(e) => setTyped(e.currentTarget.value)}
          />
        </label>
        <Show when={changed()}>
          <button type="submit" class="primary" disabled={name.busy()}>
            {name.busy() ? "Saving…" : "Save name"}
          </button>
          <button type="button" class="link" disabled={name.busy()} onClick={() => setTyped(null)}>
            Cancel
          </button>
        </Show>
      </form>
      <Show when={name.error()}>
        <p class="error small">{name.error()}</p>
      </Show>
      <p class="muted small">
        <Show
          when={props.allowed.can_change_name && props.allowed.can_change_avatar}
          fallback="Your homeserver decides your name or picture, so not all of it can be changed here. "
        >
          Everyone on Matrix can see your name and picture.
        </Show>
      </p>
    </>
  );
}

export default function AccountSettings(props: { user: UserInfo; onSignOut: () => void }) {
  const allowed = createMemo(ownAccount);
  return (
    <>
      <Async loading={<p class="muted">Loading…</p>} failed="Could not load your account">
        <ProfileEditor userId={props.user.user_id} allowed={allowed()} />
        <Show when={allowed().provider_managed}>
          <h3 class="settings-subheading">Password and security</h3>
          <p class="muted small">Your account's password is managed by the provider you sign in with.</p>
          <Show when={allowed().management_url}>
            {(url) => (
              <button type="button" onClick={() => openUrl(url()).catch(() => {})}>
                Open your account page
              </button>
            )}
          </Show>
        </Show>
        <Show when={allowed().can_change_password}>
          <ChangePassword />
        </Show>
      </Async>
      <h3 class="settings-subheading">This session</h3>
      <dl class="account-details">
        <dt>User ID</dt>
        <dd>{props.user.user_id}</dd>
        <dt>Device ID</dt>
        <dd>{props.user.device_id}</dd>
      </dl>
      <button class="danger" onClick={() => props.onSignOut()}>
        Sign out
      </button>
    </>
  );
}
