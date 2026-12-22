"""Persist email verification and settlement actors, and scope invite uniqueness to pending rows."""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_accounts", sa.Column("email_verified_at", sa.DateTime(timezone=True)))
    op.execute(
        "UPDATE user_accounts SET email_verified_at = password_changed_at "
        "WHERE password_changed_at IS NOT NULL"
    )
    op.add_column("ledger_settlements", sa.Column("recorded_by_id", sa.String(36)))
    op.create_foreign_key(
        "fk_settlements_recorded_by",
        "ledger_settlements",
        "user_accounts",
        ["recorded_by_id"],
        ["id"],
    )
    op.create_index(
        "uq_group_invitations_pending",
        "group_invitations",
        ["group_id", "email"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.drop_constraint("uq_invitations_group_email_pending", "group_invitations", type_="unique")


def downgrade() -> None:
    # An earlier release cannot represent multiple historical invites in the same state.
    op.create_unique_constraint(
        "uq_invitations_group_email_pending", "group_invitations", ["group_id", "email", "status"]
    )
    op.drop_index("uq_group_invitations_pending", table_name="group_invitations")
    op.drop_constraint("fk_settlements_recorded_by", "ledger_settlements", type_="foreignkey")
    op.drop_column("ledger_settlements", "recorded_by_id")
    op.drop_column("user_accounts", "email_verified_at")
