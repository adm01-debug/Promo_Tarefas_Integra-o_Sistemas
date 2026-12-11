-- Fixture: migration que o ledger marca como aplicada (imutavel).
select cron.schedule(
  'sales-dispatch-1min',
  '*/1 * * * *',
  $$select net.http_post(url := 'https://exemplo/despachante')$$
);
