import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const contract = readFileSync(
  new URL('../../../contracts/04-api-contract.openapi.yaml', import.meta.url),
  'utf8',
);

describe('profile preferences OpenAPI contract', () => {
  it('requires shell preferences in responses and accepts partial updates', () => {
    const userPreferences = sectionBetween(
      contract,
      '    UserPreferences:\n',
      '    UserPreferencesResponse:\n',
    );
    const updateRequest = sectionBetween(
      contract,
      '    UpdateUserPreferencesRequest:\n',
      '    ReferenceUsageRequest:\n',
    );

    expect(userPreferences).toMatch(/required:[\s\S]*- uiVariant/);
    expect(userPreferences).toMatch(/required:[\s\S]*- tabletMode/);
    expect(userPreferences).toMatch(/required:[\s\S]*- sidebarCollapsed/);
    expect(userPreferences).toMatch(
      /uiVariant:\s*\n\s*type: string\s*\n\s*enum: \[legacy, evolution, line, air, neutral, workbench\]/,
    );
    expect(updateRequest).toMatch(
      /uiVariant:\s*\n\s*type: string\s*\n\s*enum: \[legacy, evolution, line, air, neutral, workbench\]/,
    );
    expect(userPreferences).toMatch(/tabletMode:\s*\n\s*type: boolean/);
    expect(updateRequest).toMatch(/tabletMode:\s*\n\s*type: boolean/);
    expect(userPreferences).toMatch(/sidebarCollapsed:\s*\n\s*type: boolean\s*\n\s*nullable: true/);
    expect(updateRequest).toMatch(/sidebarCollapsed:\s*\n\s*type: boolean/);
    expect(userPreferences).toMatch(/orderCutExpanded:\s*\n\s*type: boolean/);
    expect(updateRequest).toMatch(/orderCutExpanded:\s*\n\s*type: boolean/);
  });
});

function sectionBetween(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}
