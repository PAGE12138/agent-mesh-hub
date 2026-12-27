const settle = [0.16, 1, 0.3, 1] as const;
const leave = { duration: 0.14, ease: [0.4, 0, 1, 1] } as const;

export const backdropMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: 0.22, ease: settle },
  exit: { opacity: 0, transition: leave },
};

export const dialogMotion = {
  initial: { opacity: 0, y: 12, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: { duration: 0.32, ease: settle },
  exit: { opacity: 0, y: 5, scale: 0.992, transition: leave },
};

export function popoverMotion(opensUp = false) {
  return {
    initial: { opacity: 0, y: opensUp ? 6 : -6, scale: 0.985 },
    animate: { opacity: 1, y: 0, scale: 1 },
    transition: { duration: 0.24, ease: settle },
    exit: { opacity: 0, y: opensUp ? 3 : -3, scale: 0.99, transition: leave },
  };
}

export const expandMotion = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1 },
  transition: { duration: 0.28, ease: settle },
  exit: { height: 0, opacity: 0, transition: leave },
};
