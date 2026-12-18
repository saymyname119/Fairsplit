"""
modules/invitation/service.py
───────────────────────────────
Business logic for the Invitation module.

Handles the full invitation lifecycle:
  1. Create invitation → generates token, validates constraints, publishes event
  2. Accept invitation → validates token, creates user if needed, adds to group
  3. List pending → returns outstanding invitations for admin UI
  4. Cancel invitation → revokes a pending invitation
"""

from __future__ import annotations

import abc
import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from modules.group.models import GroupMemberORM, MemberRole
from modules.group.repository import GroupRepository
from modules.invitation.models import (
    AcceptInvitationRequest,
    CreateInvitationRequest,
    Invitation,
    InvitationInfo,
    InvitationORM,
    InvitationStatus,
)
from modules.invitation.repository import InvitationRepository
from modules.notification.resend_client import (
    ResendClient,
    render_invitation_html,
    render_invitation_text,
)
from modules.notification.smtp_client import SmtpClient
from modules.user.repository import UserRepository
from shared.config import get_settings
from shared.errors import ConflictError, ForbiddenError, ValidationError
from shared.events import get_event_bus

logger = logging.getLogger(__name__)

# How long an invitation link is valid
INVITATION_EXPIRY_DAYS = 7


class IInvitationService(abc.ABC):
    """Public interface for the Invitation module."""

    @abc.abstractmethod
    async def create_invitation(
        self, group_id: str, inviter_id: str, request: CreateInvitationRequest
    ) -> Invitation: ...

    @abc.abstractmethod
    async def accept_invitation(
        self, request: AcceptInvitationRequest, user_id: str, email: str
    ) -> dict[str, str]: ...

    @abc.abstractmethod
    async def get_invitation_info(self, token: str) -> InvitationInfo: ...

    @abc.abstractmethod
    async def list_pending(self, group_id: str, requester_id: str) -> list[Invitation]: ...

    @abc.abstractmethod
    async def cancel_invitation(
        self, invitation_id: str, canceller_id: str
    ) -> None: ...


class InvitationService(IInvitationService):
    """Implementation of the Invitation module business logic."""

    def __init__(
        self,
        session: AsyncSession,
        resend_client: ResendClient | None = None,
        smtp_client: SmtpClient | None = None,
    ) -> None:
        self._session = session
        self._repo = InvitationRepository(session)
        self._group_repo = GroupRepository(session)
        self._user_repo = UserRepository(session)
        self._bus = get_event_bus()
        self._settings = get_settings()
        self._resend = resend_client or ResendClient()
        self._smtp = smtp_client or SmtpClient()

    async def create_invitation(
        self, group_id: str, inviter_id: str, request: CreateInvitationRequest
    ) -> Invitation:
        """
        Create and persist a new invitation.

        Validates:
        - Group exists
        - Inviter is a group admin
        - Email is not already a group member
        - No duplicate pending invitation exists
        """
        # 1. Group must exist
        group = await self._group_repo.get_by_id_or_raise(group_id)

        # 2. Inviter must be admin
        inviter_member = await self._group_repo.get_member(group_id, inviter_id)
        if not inviter_member or inviter_member.role != MemberRole.ADMIN:
            raise ForbiddenError("Only group admins can send invitations")

        email = request.email.lower().strip()

        # 3. Check if this email belongs to an existing user who is already a member
        existing_user = await self._user_repo.get_by_email(email)
        if existing_user:
            is_member = await self._group_repo.is_member(group_id, existing_user.id)
            if is_member:
                raise ConflictError(f"{email} is already a member of this group")

        # 4. Check for duplicate pending invitation
        existing_invite = await self._repo.get_pending_by_email_and_group(email, group_id)
        if existing_invite:
            raise ConflictError(
                f"A pending invitation already exists for {email} in this group"
            )

        # 5. Create the invitation
        token = str(uuid.uuid4())
        now = datetime.now(UTC)
        orm_invitation = InvitationORM(
            group_id=group_id,
            invited_by_id=inviter_id,
            email=email,
            token=token,
            status=InvitationStatus.PENDING,
            expires_at=now + timedelta(days=INVITATION_EXPIRY_DAYS),
        )

        created = await self._repo.create(orm_invitation)

        invitation = self._map_to_domain(created)

        # 6. Attempt email dispatch (SMTP/Gmail first if configured, else Resend)
        subject = (
            f"{invitation.invited_by_name} invited you to join "
            f"\"{invitation.group_name}\" on FairSplit"
        )
        html = render_invitation_html(
            group_name=invitation.group_name,
            invited_by_name=invitation.invited_by_name,
            invite_url=invitation.invite_url,
        )
        text = render_invitation_text(
            group_name=invitation.group_name,
            invited_by_name=invitation.invited_by_name,
            invite_url=invitation.invite_url,
        )

        if self._smtp.is_configured:
            smtp_success = await self._smtp.send_email(
                to=email,
                subject=subject,
                html=html,
                text=text,
            )
            if smtp_success:
                invitation.email_dispatched = True
                invitation.delivery_status = f"Dispatched via SMTP to {email}"
            else:
                invitation.email_dispatched = False
                invitation.delivery_status = (
                    self._smtp.last_error or "SMTP dispatch failed"
                )
        elif self._resend.is_configured:
            res = await self._resend.send_email(
                to=email,
                subject=subject,
                html=html,
                text=text,
            )
            if res and res.get("id"):
                invitation.email_dispatched = True
                invitation.delivery_status = f"Dispatched via Resend (id={res.get('id')})"
            else:
                invitation.email_dispatched = False
                invitation.delivery_status = self._resend.last_error or "Resend dispatch failed"
        else:
            invitation.email_dispatched = False
            invitation.delivery_status = (
                "No email provider (SMTP/Resend) configured on server."
            )

        # 7. Publish event for notification module (e.g. logging/in-app)
        from shared.events.event_types import InvitationCreated

        self._bus.publish(
            InvitationCreated(
                invitation_id=invitation.id,
                group_id=group_id,
                group_name=invitation.group_name,
                email=email,
                token=token,
                invited_by_name=invitation.invited_by_name,
            )
        )

        logger.info(
            f"Invitation created: {email} → group '{group.name}' "
            f"(token={token[:8]}…, email_dispatched={invitation.email_dispatched}, "
            f"delivery_status='{invitation.delivery_status}')"
        )

        return invitation

    async def accept_invitation(
        self, request: AcceptInvitationRequest, user_id: str, email: str
    ) -> dict[str, str]:
        """Join the invited group using the recipient's existing session."""
        invitation = await self._repo.get_by_token_or_raise(request.token, for_update=True)
        if invitation.email != email.strip().lower():
            raise ForbiddenError("Sign in with the email address this invitation was sent to.")

        is_member = await self._group_repo.is_member(invitation.group_id, user_id)
        if invitation.status == InvitationStatus.PENDING:
            if invitation.expires_at <= datetime.now(UTC):
                raise ValidationError("This invitation has expired")
            if not is_member:
                await self._group_repo.add_member(
                    GroupMemberORM(
                        group_id=invitation.group_id,
                        user_id=user_id,
                        role=MemberRole.MEMBER,
                    )
                )
                from shared.events import MemberAdded

                self._bus.publish(
                    MemberAdded(
                        group_id=invitation.group_id,
                        user_id=user_id,
                        added_by_id=invitation.invited_by_id,
                    )
                )
            await self._repo.mark_status(invitation.id, InvitationStatus.ACCEPTED)
        elif invitation.status != InvitationStatus.ACCEPTED or not is_member:
            raise ValidationError("This invitation is no longer available")

        return {"group_id": invitation.group_id, "user_id": user_id}

    async def get_invitation_info(self, token: str) -> InvitationInfo:
        """
        Get public info about an invitation — used when someone clicks the
        invite link, before they accept. No auth required.
        """
        invitation = await self._repo.get_by_token_or_raise(token)

        now = datetime.now(UTC)
        is_expired = now >= invitation.expires_at

        return InvitationInfo(
            id=invitation.id,
            group_name=invitation.group.name if invitation.group else "Unknown Group",
            invited_by_name=(
                invitation.invited_by.name if invitation.invited_by else "Unknown"
            ),
            email=invitation.email,
            status=InvitationStatus(invitation.status),
            is_expired=is_expired,
        )

    async def list_pending(self, group_id: str, requester_id: str) -> list[Invitation]:
        """List pending invitations for a group admin."""
        member = await self._group_repo.get_member(group_id, requester_id)
        if not member or member.role != MemberRole.ADMIN:
            raise ForbiddenError("Only group admins can view invitations")
        orm_list = await self._repo.list_pending_for_group(group_id)
        return [self._map_to_domain(inv) for inv in orm_list]

    async def cancel_invitation(
        self, invitation_id: str, canceller_id: str
    ) -> None:
        """Cancel a pending invitation. Only the group admin can do this."""
        invitation = await self._repo.get_by_id_or_raise(invitation_id, for_update=True)

        if invitation.status != InvitationStatus.PENDING:
            raise ValidationError("Only pending invitations can be cancelled")

        # Verify canceller is admin of the group
        canceller = await self._group_repo.get_member(
            invitation.group_id, canceller_id
        )
        if not canceller or canceller.role != MemberRole.ADMIN:
            raise ForbiddenError("Only group admins can cancel invitations")

        await self._repo.mark_status(invitation_id, InvitationStatus.CANCELLED)
        logger.info(f"Invitation {invitation_id} cancelled by {canceller_id}")

    def _map_to_domain(self, orm: InvitationORM) -> Invitation:
        """Map ORM model to domain model."""
        base_url = self._settings.app_base_url.rstrip("/")
        invite_url = f"{base_url}/invite/accept?token={orm.token}"
        return Invitation(
            id=orm.id,
            group_id=orm.group_id,
            group_name=orm.group.name if orm.group else "Unknown Group",
            invited_by_id=orm.invited_by_id,
            invited_by_name=(
                orm.invited_by.name if orm.invited_by else "Unknown"
            ),
            email=orm.email,
            status=InvitationStatus(orm.status),
            token=orm.token,
            invite_url=invite_url,
            created_at=orm.created_at,
            expires_at=orm.expires_at,
        )
