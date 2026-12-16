export interface RaycastGaps {
	innerGap: number;
	outerGap: number;
}

interface RaycastSnapshot {
	tables?: {
		internal_extensions?: {
			id: string;
			syncedMeta?: { innerGap?: number; outerGap?: number };
		}[];
	};
}

export function raycastSnapshotDirectory() {
	return `${hs.fs.homeDirectory()}/Library/Application Support/com.raycast.macos/cloud-sync/settings-snapshots`;
}

// Reads Window Management's gaps from Raycast's newest Cloud Sync settings snapshot; throws if they can't be found.
export function readRaycastGaps(directory = raycastSnapshotDirectory()): RaycastGaps {
	const files = (hs.fs.list(directory) ?? []).filter(file => file.endsWith('.json'));
	let latest: string | null = null;
	let latestTime = -Infinity;
	for (const file of files) {
		const modified = hs.fs.attributes(`${directory}/${file}`)?.modificationDate ?? -Infinity;
		if (modified > latestTime) {
			latest = file;
			latestTime = modified;
		}
	}
	if (!latest) throw new Error('No settings snapshots found (is Cloud Sync enabled?)');

	const text = hs.fs.read(`${directory}/${latest}`);
	if (text == null) throw new Error(`Could not read ${latest}`);
	const snapshot = JSON.parse(text) as RaycastSnapshot;
	const extension = (snapshot.tables?.internal_extensions ?? []).find(item => item.id === 'e:r:window-management');
	if (!extension) throw new Error(`window-management entry not found in ${latest}`);

	const { innerGap, outerGap } = extension.syncedMeta ?? {};
	if (!Number.isFinite(innerGap) || !Number.isFinite(outerGap) || (innerGap as number) < 0 || (outerGap as number) < 0) {
		throw new Error('snapshot has invalid gap values');
	}
	return { innerGap: innerGap as number, outerGap: outerGap as number };
}
