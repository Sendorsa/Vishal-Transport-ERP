-- READ-ONLY. Data volume, to decide the next performance step (Diesel month-scoped reads, report aggregation, paging).
-- Three independent SELECTs: run each one on its own in the SQL editor (select its text → Run), it shows one result.
-- They only count and measure; they change nothing. The SQL editor's role bypasses RLS, so the counts are exact.

-- 1. Every business and audit table: exact rows, size on disk (with indexes) and the span of its `date` column.
select t.table_schema as schema,
       t.table_name as "table",
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint as rows,
       pg_size_pretty(pg_total_relation_size(format('%I.%I', t.table_schema, t.table_name)::regclass)) as total_size,
       case when exists (select 1 from information_schema.columns c where c.table_schema = t.table_schema and c.table_name = t.table_name and c.column_name = 'date')
            then (xpath('/row/r/text()', query_to_xml(format('select min(date)::text || '' to '' || max(date)::text as r from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text
       end as date_span
from information_schema.tables t
where t.table_schema in ('core', 'fuel', 'finance', 'billing', 'ops', 'expense', 'audit') and t.table_type = 'BASE TABLE'
order by pg_total_relation_size(format('%I.%I', t.table_schema, t.table_name)::regclass) desc, 1, 2;

-- 2. Growth per month (IST): diesel entries by their date, audit events by when they were recorded.
select 'fuel.diesel_entries' as source, to_char(date, 'YYYY-MM') as month, count(*) as rows from fuel.diesel_entries group by 2
union all
select 'audit.events', to_char(at at time zone 'Asia/Kolkata', 'YYYY-MM'), count(*) from audit.events group by 2
order by 1, 2;

-- 3. The widest rows on hot read paths: audit snapshots per module, and customer logos (read with every customer list).
select 'audit.events · ' || module as what, count(*) as rows, pg_size_pretty(sum(pg_column_size(e.*))::bigint) as total, pg_size_pretty(avg(pg_column_size(e.*))::bigint) as per_row
from audit.events e group by module
union all
select 'core.customers · logo_data_url', count(*) filter (where logo_data_url is not null), pg_size_pretty(coalesce(sum(octet_length(logo_data_url)), 0)::bigint), pg_size_pretty(coalesce(avg(octet_length(logo_data_url)), 0)::bigint)
from core.customers
order by 1;
