// Small stroke icons (24×24 grid), sized by CSS via `.icon`.
import type { JSX } from "@solidjs/web";

function Icon(props: { children: JSX.Element; size?: number }) {
  return (
    <svg
      class="icon"
      width={props.size ?? 20}
      height={props.size ?? 20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

type P = { size?: number };

export const ArrowLeftIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Icon>
);
export const MoreVerticalIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="5" r="1.2" />
    <circle cx="12" cy="12" r="1.2" />
    <circle cx="12" cy="19" r="1.2" />
  </Icon>
);
export const SendIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
  </Icon>
);
export const ArrowDownIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Icon>
);
export const ChevronDownIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);
export const ChevronLeftIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m15 18-6-6 6-6" />
  </Icon>
);
export const ChevronRightIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m9 18 6-6-6-6" />
  </Icon>
);
export const CheckIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);
export const StarIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2L5.8 21 7 14.2 2 9.3l6.9-1z" />
  </Icon>
);
export const BellIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a2 2 0 0 0 3.4 0" />
  </Icon>
);
export const SearchIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="11" cy="11" r="7" />
    <path d="m21 21-4.3-4.3" />
  </Icon>
);
export const PollIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M5 21V10M12 21V4M19 21v-7" />
  </Icon>
);
export const MapPinIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
    <circle cx="12" cy="10" r="2.5" />
  </Icon>
);
export const HashIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />
  </Icon>
);
export const AtIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
  </Icon>
);
export const ChatIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
  </Icon>
);
export const PlusIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);
export const PaperclipIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m21 11.5-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
  </Icon>
);
export const PlusCircleIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v8M8 12h8" />
  </Icon>
);
export const CompassIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="10" />
    <path d="m16.2 7.8-2.1 6.3-6.3 2.1 2.1-6.3z" />
  </Icon>
);
// --- Room menu ---
/** A conversation with something new in it. */
export const UnreadIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12.5 4H6a2 2 0 0 0-2 2v15l4-4h10a2 2 0 0 0 2-2v-3.5" />
    <circle cx="19" cy="5" r="3" fill="currentColor" stroke="none" />
  </Icon>
);
export const LayersIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m12 3 9 5-9 5-9-5 9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5" />
  </Icon>
);
export const HomeIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M3 11.5 12 4l9 7.5M5.5 10v10h13V10" />
  </Icon>
);
export const UserIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </Icon>
);
export const ClockIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
);

export const StickerIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9.5L21 14.5V5a2 2 0 0 0-2-2z" />
    <path d="M14 21v-5a2 2 0 0 1 2-2h5" />
    <path d="M8 13s1.5 2 4 2" />
    <path d="M9 9h.01M15 9h.01" />
  </Icon>
);
export const GearIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </Icon>
);
export const LogOutIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
  </Icon>
);
export const UserPlusIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M19 8v6M22 11h-6" />
  </Icon>
);
export const UsersIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
  </Icon>
);
export const SmileIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" />
  </Icon>
);
export const ReplyIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M9 17 4 12l5-5" />
    <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
  </Icon>
);
export const ThreadIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M4 5h16M4 10h10M4 15h6" />
    <path d="M14 17a3 3 0 0 0 3 3h3m0 0-2.5-2.5M20 20l-2.5 2.5" />
  </Icon>
);
export const PencilIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
  </Icon>
);
export const TrashIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </Icon>
);
export const MessageIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
  </Icon>
);
export const CopyAtIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
  </Icon>
);
export const CopyIcon = (p: P) => (
  <Icon size={p.size}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
  </Icon>
);
export const LinkIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1.5 1.500M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500" />
  </Icon>
);
export const DoorIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h8M14 3l5 2v14l-5 2zM11 12h.01" />
  </Icon>
);
export const SortIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M3 6h18M6 12h12M10 18h4" />
  </Icon>
);
export const BellOffIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M8.7 3A6 6 0 0 1 18 8c0 3 .6 5 1.4 6.4M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M10.3 21a2 2 0 0 0 3.4 0M2 2l20 20" />
  </Icon>
);
export const EyeOffIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M17.9 17.9A10.1 10.1 0 0 1 12 20c-7 0-10-8-10-8a18 18 0 0 1 4.1-5.9M9.9 4.2A9.8 9.8 0 0 1 12 4c7 0 10 8 10 8a18 18 0 0 1-2.2 3.2M1 1l22 22M14.1 14.1a3 3 0 1 1-4.2-4.2" />
  </Icon>
);
export const BanIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="10" />
    <path d="m4.9 4.9 14.2 14.2" />
  </Icon>
);
export const PinIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </Icon>
);
export const ShieldAlertIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z" />
    <path d="M12 8v5M12 16v.01" />
  </Icon>
);
export const LockIcon = (p: P) => (
  <Icon size={p.size}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </Icon>
);
export const ShieldIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z" />
    <path d="m9 12 2 2 4-4" />
  </Icon>
);
export const ForwardIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M15 14l5-5-5-5" />
    <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
  </Icon>
);
export const ShareIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
  </Icon>
);
export const AlertIcon = (p: P) => (
  <Icon size={p.size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v5M12 16h.01" />
  </Icon>
);
export const CodeIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />
  </Icon>
);
// --- Messages ---
export const MoreIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.5" />
  </Icon>
);
export const RetryIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5" />
  </Icon>
);
export const DownloadIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M12 3v12m0 0 5-5m-5 5-5-5M4 20h16" />
  </Icon>
);
export const OpenOutsideIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Icon>
);

export const CloseIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Icon>
);
export const VideoIcon = (p: P) => (
  <Icon size={p.size}>
    <path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11" />
    <rect x="2" y="6" width="14" height="12" rx="2" />
  </Icon>
);
