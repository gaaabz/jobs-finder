import type { AppUpdate } from '@jobs-finder/database/app-update';

export function updateText({ status, version, percent, problem }: AppUpdate): {
  label: string;
  detail: string;
} {
  if (status === 'downloading')
    return { label: `Downloading ${percent}%`, detail: `Downloading version ${version}` };
  if (status === 'installing')
    return { label: 'Restarting…', detail: `Closing the app to install version ${version}` };
  if (problem === 'download')
    return {
      label: 'Retry download',
      detail: `Version ${version} could not be downloaded. Check your connection and try again.`,
    };
  if (problem === 'sending')
    return {
      label: 'Sending, try again soon',
      detail: 'An application is being sent. Update when it finishes.',
    };
  if (problem === 'install')
    return { label: 'Retry update', detail: `Version ${version} could not be installed.` };
  if (status === 'ready')
    return {
      label: 'Restart to update',
      detail: `Installs version ${version} and opens the app again. A running search stops.`,
    };
  return {
    label: `Update to ${version}`,
    detail: `Version ${version} is available. Click to download it.`,
  };
}
