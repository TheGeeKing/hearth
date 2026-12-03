import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { readCoordinates, sendLocation, type GeoPoint } from "./lib/api";
import { formatPoint } from "./lib/geo";
import { Modal, useAction } from "./ui";
import { MapPinIcon } from "./icons";

/** Share where you are, or any place: coordinates, or a link from a map site. */
export default function LocationDialog(props: {
  roomId: string;
  threadId?: string;
  onClose: () => void;
}) {
  const { busy, error, setError, run } = useAction();
  const [typed, setTyped] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [point, setPoint] = createSignal<GeoPoint | null>(null);
  const [locating, setLocating] = createSignal(false);
  const [unreadable, setUnreadable] = createSignal(false);

  // Read the typed text after a short pause.
  createEffect(() => {
    const text = typed().trim();
    if (!text) {
      setUnreadable(false);
      return;
    }
    const timer = setTimeout(async () => {
      const found = await readCoordinates(text).catch(() => null);
      setUnreadable(!found);
      if (found) setPoint(found);
    }, 250);
    onCleanup(() => clearTimeout(timer));
  });

  function locate() {
    if (!("geolocation" in navigator)) {
      setError("This computer can't tell Hearth where it is. Enter coordinates instead.");
      return;
    }
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setTyped("");
        setPoint({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        });
      },
      (e) => {
        setLocating(false);
        setError(
          e.code === e.PERMISSION_DENIED
            ? "Location is turned off for Hearth. Allow it in Windows settings, or enter coordinates instead."
            : "Could not find your position. Enter coordinates instead.",
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }

  async function send() {
    const p = point();
    if (!p) return;
    const done = await run(async () => {
      await sendLocation(props.roomId, p, label().trim() || null, props.threadId ?? null);
      return true;
    });
    if (done) props.onClose();
  }

  return (
    <Modal title="Share a location" onClose={props.onClose}>
      <button type="button" class="location-here" onClick={locate} disabled={locating() || busy()}>
        <MapPinIcon size={18} /> {locating() ? "Finding you…" : "Use my current location"}
      </button>
      <label class="profile-field">
        <span class="profile-label">Or enter coordinates, or paste a map link</span>
        <input
          value={typed()}
          placeholder="48.8566, 2.3522  or  https://www.openstreetmap.org/…"
          onInput={(e) => setTyped(e.currentTarget.value)}
        />
      </label>
      <Show when={unreadable()}>
        <p class="error small">Could not find coordinates in that.</p>
      </Show>
      <label class="profile-field">
        <span class="profile-label">Name (optional)</span>
        <input
          value={label()}
          maxLength={120}
          placeholder="The office, meeting point…"
          onInput={(e) => setLabel(e.currentTarget.value)}
        />
      </label>
      <Show when={point()}>
        {(p) => (
          <p class="muted small">
            <MapPinIcon size={14} /> {formatPoint(p())}. Everyone in the room will be able to see this place.
          </p>
        )}
      </Show>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={props.onClose} disabled={busy()}>
          Cancel
        </button>
        <button onClick={send} disabled={busy() || !point()}>
          {busy() ? "Sending…" : "Send location"}
        </button>
      </div>
    </Modal>
  );
}
