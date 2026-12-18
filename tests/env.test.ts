import { expect, test } from 'vitest'
import { testDatabaseUrl } from '../scripts/env'

const DATABASE_URL = 'postgresql://localhost/ody_dev'

test('I03 · missing test configuration never falls back to the development URL', () => {
  expect(() => testDatabaseUrl({ DATABASE_URL })).toThrow('Missing test database')
})

test.each([
  DATABASE_URL,
  'postgresql://localhost/ody_production',
  'postgresql://localhost/ody_test?database=ody_dev',
  'postgresql://localhost/ody_dev%2Fody_test',
  'https://localhost/ody_test',
])('I03 · reject unsafe test target %s', TEST_DATABASE_URL => {
  expect(() => testDatabaseUrl({ DATABASE_URL, TEST_DATABASE_URL })).toThrow(/PostgreSQL/)
})

test('I03 · reject a development URL overriding the database via a query parameter', () => {
  expect(() => testDatabaseUrl({
    DATABASE_URL: DATABASE_URL + '?database=ody_test',
    TEST_DATABASE_URL: 'postgresql://localhost/ody_test',
  })).toThrow(/PostgreSQL/)
})

test('I03 · the _test suffix alone cannot authorize a shared database', () => {
  const url = 'postgresql://localhost/shared_test'
  expect(() => testDatabaseUrl({ DATABASE_URL: url, TEST_DATABASE_URL: url })).toThrow()
})
