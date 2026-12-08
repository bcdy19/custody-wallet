const paths = {
  overview: "M3 3h4.5v4.5H3zM8.5 3H13v4.5H8.5zM3 8.5h4.5V13H3zM8.5 8.5H13V13H8.5z",
  accounts: "M6 7.2a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM1.8 13.4c.4-2.3 2.1-3.7 4.2-3.7s3.8 1.4 4.2 3.7M10.6 2.6a2.3 2.3 0 0 1 0 4.4M12 9.9c1.2.5 2 1.7 2.2 3.5",
  deposit: "M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 13.5h10",
  withdraw: "M8 10.5V3M4.8 6.2 8 3l3.2 3.2M3 13.5h10",
  sweep: "M2.5 3.5h3l2.5 4.5M2.5 12.5h3L8 8h5.5M11.3 5.8 13.5 8l-2.2 2.2",
  safe: "M2.5 3h11v10h-11zM8 10.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM8 5.7V4.8M8 11.2v-.9M4.5 13v1M11.5 13v1",
  wallet: "M2.5 4.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-10zM2.5 4.5V4a1 1 0 0 1 1-1h7.5M10.5 8.5h1.2",
  policy: "M8 2 13 3.8v3.9c0 3-2.1 5.3-5 6.3-2.9-1-5-3.3-5-6.3V3.8zM5.8 8l1.6 1.6 2.9-3",
  copy: "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7",
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  close: "M4 4l8 8M12 4l-8 8",
  external: "M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
