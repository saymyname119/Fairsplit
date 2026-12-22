"""Store revocable browser sessions."""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_browser_sessions",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("user_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("password_changed_at", sa.DateTime(timezone=True)),
        sa.Column("avatar_url", sa.String()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("access_expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.execute("ALTER TABLE user_browser_sessions ENABLE ROW LEVEL SECURITY")
    op.create_index("ix_user_browser_sessions_user_id", "user_browser_sessions", ["user_id"])
    op.create_index("ix_user_browser_sessions_expires_at", "user_browser_sessions", ["expires_at"])


def downgrade() -> None:
    op.drop_table("user_browser_sessions")
