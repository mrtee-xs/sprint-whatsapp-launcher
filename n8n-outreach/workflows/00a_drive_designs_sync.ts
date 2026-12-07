import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const DESIGNS_FOLDER_ID = '1Jg94P0awH7FH-cpzBY9HyxQB4YNjxjWC';

const schedule = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Every 15 Min Sync',
    parameters: {
      rule: {
        interval: [{ field: 'minutes', minutesInterval: 15 }],
      },
    },
  },
});

const listDriveDesigns = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'List Drive Designs Folder',
    credentials: {
      googleDriveOAuth2Api: { id: 'Sn5tUv1eLz3iUIGS', name: 'Google Drive account' },
    },
    parameters: {
      resource: 'fileFolder',
      operation: 'search',
      searchMethod: 'query',
      returnAll: true,
      filter: {
        folderId: { __rl: true, mode: 'id', value: DESIGNS_FOLDER_ID },
        whatToSearch: 'files',
      },
      options: {
        fields: ['*'],
      },
    },
  },
});

const readQueue = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Outreach Queue',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'read',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      options: {},
    },
  },
});

const matchDesignsCode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Match New Drive Designs to Leads',
    parameters: {
      jsCode: `const driveItems = $('List Drive Designs Folder').all().map(i => i.json);
const queueItems = $('Read Outreach Queue').all().map(i => i.json);

const norm = (s) => String(s || '').replace(/\\([^)]*\\)/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');

const byNum = {};
const byNorm = {};
for (const f of driveItems) {
  const name = String(f.name || '');
  const mime = String(f.mimeType || '');
  if (!mime.startsWith('image/')) continue;
  const low = name.toLowerCase();
  if (low.includes('_copy') || low.includes('_alt')) continue;
  const m = name.match(/^0*(\\d+)[\\s_\\-]/);
  if (m) {
    const num = String(parseInt(m[1], 10));
    const prev = byNum[num];
    if (!prev || (low.endsWith('.png') && !String(prev.name || '').toLowerCase().endsWith('.png'))) {
      byNum[num] = f;
    }
  }
  const stem = name.replace(/\\.[^.]+$/, '');
  byNorm[norm(stem)] = f;
}

const updates = [];
const briefUpdates = [];
for (const row of queueItems) {
  const num = String(row['Lead #'] || '').trim();
  if (!num) continue;
  const brand = String(row['Brand Name'] || '').trim();
  const status = String(row['Outreach Status'] || '').trim();
  const phone = String(row['Phone (E164)'] || '').trim();
  const existingId = String(row['Drive File ID'] || '').trim();

  let matched = byNum[num];
  if (!matched) {
    const nb = norm(brand);
    for (const [k, cand] of Object.entries(byNorm)) {
      if (nb && nb.length >= 4 && (k.includes(nb) || nb.includes(k))) {
        matched = cand;
        break;
      }
    }
  }
  if (!matched) continue;

  const isPng = String(matched.name || '').toLowerCase().endsWith('.png');
  const fileChanged = matched.id !== existingId;
  const shouldPromote = (status === 'Needs Design' && !!phone) || (status === 'Flagged' && isPng && fileChanged && !!phone);

  if (fileChanged || shouldPromote) {
    const newStatus = shouldPromote ? 'Ready' : status;
    updates.push({
      json: {
        'Lead #': num,
        'Drive File ID': matched.id,
        'Design Filename': matched.name,
        'Outreach Status': newStatus,
        'Brief Status': 'Uploaded to Drive',
      },
    });
  }
}

return updates;`,
    },
  },
});

const hasUpdates = ifElse({
  version: 2.2,
  config: {
    name: 'Any New Designs Matched?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'has-drive-id',
            leftValue: expr('{{ $json["Drive File ID"] }}'),
            rightValue: '',
            operator: { type: 'string', operation: 'notEmpty' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const updateQueue = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Update Queue With Matched Design',
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'appendOrUpdate',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      columns: {
        mappingMode: 'defineBelow',
        matchingColumns: ['Lead #'],
        value: {
          'Lead #': expr('{{ $json["Lead #"] }}'),
          'Drive File ID': expr('{{ $json["Drive File ID"] }}'),
          'Design Filename': expr('{{ $json["Design Filename"] }}'),
          'Outreach Status': expr('{{ $json["Outreach Status"] }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Drive File ID', displayName: 'Drive File ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Design Filename', displayName: 'Design Filename', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const updateBriefStatus = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Mark Design Brief Uploaded',
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'update',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Design Briefs (Flyer Factory)' },
      columns: {
        mappingMode: 'defineBelow',
        matchingColumns: ['Lead #'],
        value: {
          'Lead #': expr('{{ $("Match New Drive Designs to Leads").item.json["Lead #"] }}'),
          'Design Status': 'Uploaded to Drive',
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Design Status', displayName: 'Design Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

export default workflow('design-outreach-0a-drive-sync', 'Design Outreach — 0A. Drive Designs & Sheet Sync', { settings: { timezone: 'Africa/Lagos' } })
  .add(schedule)
  .to(listDriveDesigns)
  .to(readQueue)
  .to(matchDesignsCode)
  .to(
    hasUpdates.onTrue(
      updateQueue.to(updateBriefStatus)
    )
  );
