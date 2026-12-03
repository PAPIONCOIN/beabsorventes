alter table customers add column if not exists document text not null default '';
alter table orders add column if not exists document text not null default '';
alter table orders add column if not exists shipping_service_id integer not null default 0;
alter table orders add column if not exists me_uuid text not null default '';
alter table orders add column if not exists payment_reference text not null default '';
