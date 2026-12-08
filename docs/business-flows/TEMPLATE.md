# Business Flow Template

이 파일은 섹션 메뉴다. 모든 항목을 채우지 않는다. 복잡성에 필요한 항목만 사용한다.
작성·승인·검증·Merge Gate 절차는 [`.cursor/rules/documentation-governance.mdc`](../../.cursor/rules/documentation-governance.mdc)를 따른다.

Business Flow는 **실제 구현되고 검증된** 업무 동작을 기록한다. 구현 예정 설계를 Approved 계약처럼 쓰지 않는다.

```yaml
flowId: example-flow-id
flowName: Example Flow Name
designStatus: Draft # Draft | Under Review | Approved | Superseded
implementationStatus: Not Started # Not Started | In Progress | Implemented | Verified
participatingDomains: []
stageBoundary: Cxx
supersedes: null
supersededBy: null
lastReviewed: YYYY-MM-DD
```

Feature Branch·Commit Hash를 front matter 필수로 두지 않는다.

## Flow Name

## Purpose

## Participating Domains

## Preconditions

요청이 시작되기 **전**에 이미 참이어야 하는 조건만 적는다.
입력 형식, 인증 신원, 참조 데이터 존재, 단계 상수 등.
정상 단계의 행위·가드 적용·트랜잭션 내부 판단은 Main Flow에 둔다.
**실제 구현이 전제로 삼는 조건**만 기록한다.

## Main Flow

성공으로 끝나는 **기본 경로**의 **실제** 단계 순서다.
Create / Cancel처럼 핵심 성공 시나리오를 여기에 쓴다.
HTTP method별 인증·가드 스택이 다르면 method를 구분해 적는다.
미구현·미확정 경로를 확정된 것처럼 쓰지 않는다.

## Alternative Flow

성공 또는 허용된 분기이나 Main과 **다른 정상 경로**다.
예: 이미 CANCELLED인 예약에 대한 멱등 취소(변경 없음).
계약적 거절·오류 응답은 Failure Flow에 둔다.
구현·테스트로 확인된 분기만 적는다.

## Failure Flow

계약적으로 요청이 거절되거나 롤백되는 경로다.
예: 409 점유 실패, 404 비소유, 검증 실패.
Alternative(허용 분기)와 섞지 않는다.
실제 응답·롤백 동작과 일치해야 한다.

## State Transition

상태머신이 있을 때만 작성한다. 필요 시 Mermaid를 보조로 쓰고, 정책 문장이 정본이다.
코드에 반영된 전이만 기록한다.

## Transaction Boundary

원자성·부분 실패가 있을 때만 작성한다.
생성·취소 각각에 트랜잭션 범위와 **성공 판정**(예: occupy/release `count`)을 실제 구현 기준으로 적는다.

## Concurrency Considerations

동시성 불변식이 있을 때만 작성한다. 검증된 동작과 모순되지 않게 쓴다.

## Recovery Policy

Retry / Reconcile / 복구가 있을 때만 작성한다. 구현된 정책만 적는다.

## Domain Responsibility

Cross-domain Flow에서 Domain별 쓰기·읽기·상태 책임을 적는다.
실제 Service / Repository 호출 경로와 승인된 Rule이 모순되지 않게 쓴다.

## Stage Boundary

C 단계 재구현 중에는 필수. 포함/제외를 명시한다.

## Verification Evidence

Required 검증이 끝난 뒤 채운다. 테스트 전체 로그·민감 정보를 복사하지 않는다.

- Required Test Group (이름·범위만)
- 검증 결과 요약 (통과 여부·범위)
- Concurrency 검증 결과 (해당 시)
- Semantic Review 결과 요약

## Implementation Evidence

구현을 찾을 수 있는 경로만 기록한다. Production 코드를 복사하지 않는다.

- 주요 Controller (경로)
- 주요 Service (경로)
- 주요 Repository (경로)
- 주요 상태 변경 책임 (어떤 모듈이 무엇을 쓰는지 한 줄)

## Open Decisions

미확정만 적는다. 확정되면 본문 정책으로 옮기고 비운다.
미확정을 확정 정책처럼 쓰지 않는다.

## Related Documents

- Rules
- OpenAPI / API contracts
- Stage designs (Production / Test Scope / Test Architecture)
- Related Business Flows

## Policy Change Log

Git 이력을 복제하지 않는다. Approved 정책이 바뀔 때 또는 AUTO_FIX 기록 시 추가한다.

| Date | Reason | Policy Changed | Affected Domains / Use Cases | Impact on Existing Implementation | Approval | Related Docs |
|---|---|---|---|---|---|---|
| | | | | | | |
