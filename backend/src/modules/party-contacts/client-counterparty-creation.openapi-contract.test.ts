import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CREATE_MAX } from './client-counterparty-creation.controller';
import { CLIENT_NAME_MAX, CREATION_WINDOW_PERMISSIONS } from './client-counterparty-creation.repository';

const contract = readFileSync(new URL('../../../contracts/04-api-contract.openapi.yaml', import.meta.url), 'utf8');
/** A block of the document: from its key to the next key of the same depth. */
const block = (key: string) => {
  const start = contract.indexOf(`\n${key}:\n`) + 1;
  if (start === 0) throw new Error(`${key} is not in the contract`);
  const next = new RegExp(`^ {${key.length - key.trimStart().length}}\\S`, 'gm');
  next.lastIndex = start + key.length;
  return contract.slice(start, next.exec(contract)?.index);
};

describe('clients from 1C counterparties: OpenAPI contract', () => {
  it('describes the list and both commands with the rights and limits of the controller', () => {
    const list = block('  /api/v1/client-counterparty-creation');
    const link = block('  /api/v1/client-counterparty-creation/link');
    const rights = `x-permissions: [${CREATION_WINDOW_PERMISSIONS.join(', ')}]`;
    expect(list.split(rights)).toHaveLength(3);
    expect(link.split(rights)).toHaveLength(2);
    expect(list).toContain(`maxItems: ${CREATE_MAX}`);
    expect(list).toContain(`maxLength: ${CLIENT_NAME_MAX}`);
    expect(link).toContain('required: [refKey1c, clientId, decisionVersion]');
    expect(block('    CounterpartiesWithoutClient')).toContain('required: [available, complete, candidates, autocreate]');
    for (const name of ['ClientFromCounterpartyResult', 'CounterpartyLinkResult']) expect(block(`    ${name}`)).toMatch(/key_in_two_bases, (bulk_refused, )?busy, unknown, forbidden, uncertain\]/);
  });
});
