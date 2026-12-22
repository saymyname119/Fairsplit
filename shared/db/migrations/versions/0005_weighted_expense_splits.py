"""Store the original weight for each participant in a weighted expense split."""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("expense_splits", sa.Column("share", sa.Numeric(19, 4), nullable=True))


def downgrade() -> None:
    op.drop_column("expense_splits", "share")
