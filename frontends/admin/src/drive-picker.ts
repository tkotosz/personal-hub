/**
 * "Add from Drive": Google's file picker, so the owner can give the files service access to
 * files they put into Drive themselves. With scope drive.file the service sees only files it
 * created or that the owner picks for it; picking a file here is that grant (Google ties it to
 * the Cloud project named by `appId`, the project number). The picker runs Google's own script
 * (apis.google.com) in a frame of docs.google.com; the access token it needs comes from the files
 * service (`drivePicker`), short-lived and limited to drive.file.
 */

type PickedDocument = { id: string };
type PickerAnswer = { action: string; docs?: PickedDocument[] };

type PickerBuilder = {
  addView(view: unknown): PickerBuilder;
  enableFeature(feature: unknown): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setOrigin(origin: string): PickerBuilder;
  setTitle(title: string): PickerBuilder;
  setCallback(callback: (answer: PickerAnswer) => void): PickerBuilder;
  build(): { setVisible(visible: boolean): void };
};

type PickerApi = {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId?: unknown) => {
    setIncludeFolders(include: boolean): unknown;
    setSelectFolderEnabled(enabled: boolean): unknown;
    setMode(mode: unknown): unknown;
  };
  ViewId: { DOCS: unknown };
  Feature: { MULTISELECT_ENABLED: unknown };
  DocsViewMode: { LIST: unknown };
  Action: { PICKED: string; CANCEL: string };
};

declare global {
  interface Window {
    gapi?: { load(name: string, done: () => void): void };
    google?: { picker?: PickerApi };
  }
}

let loading: Promise<PickerApi> | null = null;

/** Loads Google's script and its picker module, once. */
function loadPicker(): Promise<PickerApi> {
  loading ??= new Promise<PickerApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.onerror = () => {
      loading = null;
      reject(new Error('Google’s file picker could not be loaded.'));
    };
    script.onload = () =>
      window.gapi?.load('picker', () => {
        const picker = window.google?.picker;
        if (picker === undefined) reject(new Error('Google’s file picker did not start.'));
        else resolve(picker);
      });
    document.head.appendChild(script);
  });
  return loading;
}

export type PickerSettings = { accessToken: string; apiKey: string; projectNumber: string };

/** Shows the picker; resolves with the ids of the files picked (empty when cancelled). */
export async function pickFromDrive(settings: PickerSettings): Promise<string[]> {
  const picker = await loadPicker();
  return new Promise<string[]>((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS);
    view.setIncludeFolders(true);
    // Folders can be picked too: their files join the hub; picking the hub's own root folder
    // (`personal-hub`) grants all of it.
    view.setSelectFolderEnabled(true);
    view.setMode(picker.DocsViewMode.LIST);
    new picker.PickerBuilder()
      .addView(view)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(settings.accessToken)
      .setDeveloperKey(settings.apiKey)
      .setAppId(settings.projectNumber)
      .setOrigin(location.origin)
      .setTitle('Add files to the hub')
      .setCallback((answer) => {
        if (answer.action === picker.Action.PICKED) resolve((answer.docs ?? []).map((doc) => doc.id));
        else if (answer.action === picker.Action.CANCEL) resolve([]);
      })
      .build()
      .setVisible(true);
  });
}
