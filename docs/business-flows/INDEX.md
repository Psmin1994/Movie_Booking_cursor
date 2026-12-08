# Business Flow Index

Agent는 관련 작업 시작 시 이 Index를 먼저 읽고, 매칭되는 Flow만 선택한다.
`designStatus: Approved`만 **현행 업무 동작**의 공식 기록으로 취급한다. Draft / Under Review는 승인 계약이 아니다. Superseded는 현행으로 사용하지 않는다.

단순 CRUD·독립 단순 조회는 이 Index에 올리지 않는다.

절차·검증·Merge Gate의 정본은 [`.cursor/rules/documentation-governance.mdc`](../../.cursor/rules/documentation-governance.mdc)다.
Structural Validator 통과는 승인이 아니다.

Business Flow는 Production Design / Test Scope / Test Architecture를 대체하지 않는다. 구현 전 설계는 별도 설계 산출물을 기준으로 한다.

| Flow ID | Path | Participating Domains | Design Status | Implementation Status | Stage Boundary | Related |
|---|---|---|---|---|---|---|

## 구현 전 참조

1. 이 Index에서 Domain / Use Case와 맞는 Flow를 검색한다.
2. **Approved** Flow만 현행 업무 정책의 기준으로 참조한다.
3. Draft / Under Review는 승인 계약으로 취급하지 않는다.
4. Superseded는 현행 기준으로 사용하지 않는다.
5. Production Design · Test Scope · Test Architecture는 **별도 설계 산출물**을 기준으로 수행한다.
6. 신규 Business Flow를 구현 전에 완성하거나 Approved로 만들 필요는 없다.
7. 기존 Approved Flow 정책을 바꾸려면 구현보다 먼저 재승인 절차(§ Approved 변경)를 따른다.
8. 구현 계획과 Approved Flow가 충돌하면 임의 변경하지 않고 사용자에게 보고한다.

## 구현 후 작성 · Index 갱신

1. Business Flow 작성 필요성을 판단한다 (여러 Domain, 상태 전이, Tx/동시성, 예외·복구, 다단계 Lifecycle).
2. 동일 Use Case면 기존 Flow를 갱신한다.
3. 독립 업무 흐름이면 신규 Flow를 생성한다 (최초 `Draft`).
4. **실제 Production 코드와 Test 결과**를 근거로 작성한다.
5. Structural Validation 및 AI Semantic Review(코드·테스트 대조)를 수행한다.
6. 사용자 승인 후 Index의 Design / Implementation Status를 갱신한다.

## Approved 변경 및 재승인

1. Approved Flow의 정책을 바꿀 때는 문서를 조용히 덮어쓰지 않는다.
2. Draft 수정본을 만들거나, `supersedes`를 가진 후속 문서를 작성한다.
3. Policy Change Log에 사유·변경 정책·영향 Domain·구현 영향·관련 문서를 기록한다.
4. `pnpm run docs:validate-business-flows`로 Structural Validation을 실행한다.
5. AI Semantic Review를 수행한다 (키워드·미확인 코드 근거만으로 PASS 금지).
6. Under Review 제출 후 **사용자 승인**으로만 Design Status를 Approved로 올린다.
7. 이 Index 행과 front matter 상태를 함께 갱신한다. 구문서는 Superseded + `supersededBy`로 둔다.
8. 정책 변경을 반영하는 구현은 새 Approved 이후에만 맞춘다.

## 검증

- Structural: `pnpm run docs:validate-business-flows`
- Semantic / Correction / Merge Gate: `documentation-governance` Rule

## 관련 산출물 책임

| 산출물 | 책임 |
|---|---|
| Cursor Rule | 반복 설계·작업 원칙 |
| Business Flow Doc | 구현·검증된 Use Case의 공식 업무 흐름 기록 |
| Production Design | 구현 단위 상세 설계 |
| Test Scope / Test Architecture | 검증 범위와 검증 방식 |
| OpenAPI | HTTP 계약 artifact |
