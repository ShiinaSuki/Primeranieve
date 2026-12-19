import { useReducedMotion } from '@/lib/media';

export type LogoSize = 'sm' | 'md' | 'lg' | 'xl';

const sizeClasses = {
  sm: 'size-8',
  md: 'size-12',
  lg: 'size-16',
  xl: 'size-20',
} satisfies Record<LogoSize, string>;

interface Props {
  size?: LogoSize;
  label?: string;
  interactive?: boolean;
}

export default function AppLogo({ size = 'md', label = '', interactive = false }: Props) {
  const reducedMotion = useReducedMotion();
  const motion = interactive && !reducedMotion ? 'transition-transform duration-500 ease-out hover:rotate-30' : '';
  return (
    <img
      src="/logo.svg"
      alt={label}
      draggable={false}
      className={`shrink-0 select-none object-contain ${sizeClasses[size]} ${motion}`}
    />
  );
}
