import { client, errorMessage, toast, useStore } from '../store';
import { downloadJson, pickJsonFile, safeFileName } from '../lib/download';
import { navigate } from '../lib/router';
import { noteValueMoment } from '../components/Support';

export async function exportLandscapeJson(landscapeId: string) {
  try {
    const doc = await client().landscapes.export(landscapeId);
    downloadJson(doc, `${safeFileName(doc.landscape.name)}.archlens.json`);
    noteValueMoment();
  } catch (e) {
    toast(errorMessage(e), 'error');
  }
}

/** Import a JSON export as a new landscape and open it. */
export async function importLandscapeJson() {
  try {
    const doc = await pickJsonFile();
    if (!doc) return;
    const r = await client().landscapes.import(doc);
    toast(`Imported "${r.data.name}"`);
    useStore.setState({ snapshot: null });
    navigate(`/l/${r.data.id}`);
  } catch (e) {
    toast(errorMessage(e), 'error');
  }
}
