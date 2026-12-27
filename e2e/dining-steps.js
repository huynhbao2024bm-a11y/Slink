'use strict';
const assert = require('node:assert/strict');

// Select a table on the floor plan, then work on the one visible ticket.
function diningSteps(page) {
  const ticket = page.locator('.dining-ticket');
  const table = label => page.locator('[data-dining-action="select-table"]').filter({
    has: page.getByText(label, { exact: true }),
  });
  const subtab = id => page.locator('[data-dining-subtab="' + id + '"]').click();
  async function recipeTab(id) {
    await subtab('recipes');
    await page.locator('[data-dining-action="recipe-tab"][data-tab="' + id + '"]').click();
  }
  async function addTable(area, label, capacity = 4) {
    await page.locator('[data-dining-action="open-add-table"]').click();
    const f = page.locator('form[data-dining="table"]');
    await f.locator('[name=area]').fill(area);
    await f.locator('[name=label]').fill(label);
    await f.locator('[name=capacity]').fill(String(capacity));
    const [r] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/dining/tables') && r.request().method() === 'POST'),
      f.getByRole('button', { name: 'Thêm bàn', exact: true }).click(),
    ]);
    assert.equal(r.status(), 201, await r.text());
    await table(label).getByText(area, { exact: true }).waitFor();
  }
  async function openTable(label, query, party = 2) {
    await table(label).click();
    await ticket.locator('[name=partySize]').fill(String(party));
    await ticket.getByRole('button', { name: 'Mở bàn', exact: true }).click();
    await ticket.locator('[data-dining-action="toggle-add-drawer"]').click();
    const search = ticket.locator('form[data-dining="search"]');
    await search.locator('[name=query]').fill(query);
    await search.getByRole('button', { name: 'Tìm', exact: true }).click();
    return ticket.locator('form[data-dining="line-add"]');
  }
  async function send() {
    await ticket.locator('form[data-dining="send"] button').click();
    await ticket.getByText('Chờ làm', { exact: true }).first().waitFor();
  }
  function kitchenLine(name, station) {
    return page.locator('.dining-kds-card').filter({ hasText: name }).filter({
      has: page.getByText(station, { exact: true }),
    });
  }
  async function serve(item) {
    for (const name of ['Bắt đầu', 'Báo xong', 'Đã phục vụ']) {
      await item.getByRole('button', { name, exact: true }).click();
    }
    await item.waitFor({ state: 'detached' });
  }
  async function split() {
    await ticket.locator('[data-dining-action="open-split-modal"]').click();
    return page.locator('form[data-dining="pay-split"]');
  }
  async function payment(mixed = false) {
    await ticket.locator('[data-dining-action="open-pay-modal"]').click();
    const form = page.locator('form[data-dining="pay"]');
    if (mixed) await form.locator('[data-pay-method="mixed"]').click();
    return form;
  }
  async function history(label, ...orders) {
    await table(label).getByText('Trống', { exact: true }).waitFor();
    await table(label).click();
    await ticket.getByRole('button', { name: 'Mở bàn', exact: true }).waitFor();
    await recipeTab('history');
    for (const order of orders) await page.getByText(label + ' · ' + order.number, { exact: true }).waitFor();
  }
  return { ticket, table, subtab, recipeTab, addTable, openTable, send, kitchenLine, serve, split, payment, history };
}

module.exports = { diningSteps };
