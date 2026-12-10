<?php

declare(strict_types=1);

namespace DoctrineMigrations;

use Doctrine\DBAL\Schema\Schema;
use Doctrine\Migrations\AbstractMigration;

final class Version20261210000001 extends AbstractMigration
{
    public function getDescription(): string
    {
        return 'Greetings, their public read model, and the Messenger tables (outbox and failed messages)';
    }

    public function up(Schema $schema): void
    {
        $this->addSql(<<<'SQL'
            CREATE TABLE greetings (
                id uuid PRIMARY KEY,
                message text NOT NULL,
                created_at timestamptz NOT NULL,
                updated_at timestamptz NOT NULL,
                published_at timestamptz NULL,
                deleted_at timestamptz NULL
            )
            SQL);
        // Public read model: written on publish, read by the public schema only.
        $this->addSql(<<<'SQL'
            CREATE TABLE published_greetings (
                id uuid PRIMARY KEY,
                message text NOT NULL,
                published_at timestamptz NOT NULL
            )
            SQL);
        // Messenger's Doctrine transport: the `outbox` and `failed` queues.
        $this->addSql(<<<'SQL'
            CREATE TABLE messenger_messages (
                id bigserial PRIMARY KEY,
                body text NOT NULL,
                headers text NOT NULL,
                queue_name varchar(190) NOT NULL,
                created_at timestamp(0) NOT NULL,
                available_at timestamp(0) NOT NULL,
                delivered_at timestamp(0) NULL
            )
            SQL);
        $this->addSql('CREATE INDEX messenger_messages_queue ON messenger_messages (queue_name, available_at, delivered_at, id)');
    }

    public function down(Schema $schema): void
    {
        $this->addSql('DROP TABLE messenger_messages');
        $this->addSql('DROP TABLE published_greetings');
        $this->addSql('DROP TABLE greetings');
    }
}
