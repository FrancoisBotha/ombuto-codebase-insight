-- Migration (MySQL): add, modify, change and drop columns and constraints.
ALTER TABLE `orders` ADD COLUMN `shipped_at` datetime NULL AFTER `total`, MODIFY COLUMN `note` varchar(500) NOT NULL;
ALTER TABLE `orders` CHANGE `total` `amount` decimal(12,2) NOT NULL;
ALTER TABLE `orders` DROP FOREIGN KEY `fk_orders_customer`;
ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_customer2` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`);
ALTER TABLE `customers` DROP INDEX `uk_email`;
ALTER TABLE customers ADD UNIQUE KEY uk_email2 (email);
DROP TABLE `legacy`;
RENAME TABLE orders TO purchase_orders;
CREATE TABLE oops SELECT * FROM customers;
