export interface DaisyThemeOption {
  value: string;
  label: string;
  dark: boolean;
}

export const DAISY_THEMES: readonly DaisyThemeOption[] = [
  { value: 'field-paper', label: 'Field Paper (Default)', dark: false },
  { value: 'night-desk', label: 'Night Desk (Default)', dark: true },
  { value: 'light', label: 'Light', dark: false },
  { value: 'corporate', label: 'Corporate', dark: false },
  { value: 'emerald', label: 'Emerald', dark: false },
  { value: 'nord', label: 'Nord', dark: false },
  { value: 'winter', label: 'Winter', dark: false },
  { value: 'lofi', label: 'Lo-Fi', dark: false },
  { value: 'dark', label: 'Dark', dark: true },
  { value: 'dim', label: 'Dim', dark: true },
  { value: 'business', label: 'Business', dark: true },
  { value: 'night', label: 'Night', dark: true },
  { value: 'dracula', label: 'Dracula', dark: true },
  { value: 'sunset', label: 'Sunset', dark: true },
  { value: 'coffee', label: 'Coffee', dark: true }
] as const;

export type DaisyTheme = (typeof DAISY_THEMES)[number]['value'];

export const DEFAULT_LIGHT_THEME: DaisyTheme = 'field-paper';
export const DEFAULT_DARK_THEME: DaisyTheme = 'night-desk';

export function isDaisyTheme(value: string | null): value is DaisyTheme {
  return Boolean(value && DAISY_THEMES.some((item) => item.value === value));
}

export function isDarkDaisyTheme(theme: string): boolean {
  return DAISY_THEMES.some((item) => item.value === theme && item.dark);
}
