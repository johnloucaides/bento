/* i386 Linux launcher. No libc, no vDSO. Only executes after an irreversible
 * privilege drop, empty supplementary groups, zero capability sets, NNP.
 * Usage: bento-drop /absolute/program [args...]
 */
.section .text
.global _start
_start:
    mov %esp,%ebp
    cmpl $2,(%ebp)
    jl fail_args
    /* setgroups32(0,NULL), then old ABI only on ENOSYS. */
    mov $206,%eax
    xor %ebx,%ebx
    xor %ecx,%ecx
    int $0x80
    cmp $-38,%eax
    jne groups_done
    mov $81,%eax
    int $0x80
groups_done:
    test %eax,%eax
    jne fail_groups
    /* setresgid32(1000,1000,1000) */
    mov $210,%eax
    mov $1000,%ebx
    mov %ebx,%ecx
    mov %ebx,%edx
    int $0x80
    test %eax,%eax
    jne fail_gid
    /* setresuid32(1000,1000,1000) */
    mov $208,%eax
    int $0x80
    test %eax,%eax
    jne fail_uid
    /* getgroups32(0,NULL) must return zero. */
    mov $205,%eax
    xor %ebx,%ebx
    xor %ecx,%ecx
    int $0x80
    cmp $-38,%eax
    jne getgroups_done
    mov $80,%eax
    int $0x80
getgroups_done:
    test %eax,%eax
    jne fail_verify
    /* getresuid32 and getresgid32: all three IDs must be 1000. */
    mov $209,%eax
    mov $ids,%ebx
    lea 4(%ebx),%ecx
    lea 8(%ebx),%edx
    int $0x80
    test %eax,%eax
    jne fail_verify
    call check_ids
    mov $211,%eax
    int $0x80
    test %eax,%eax
    jne fail_verify
    call check_ids
    /* capget v3: effective, permitted and inheritable sets all zero. */
    mov $184,%eax
    mov $cap_header,%ebx
    mov $cap_data,%ecx
    int $0x80
    test %eax,%eax
    jne fail_caps
    mov $cap_data,%esi
    mov $6,%ecx
check_caps:
    cmpl $0,(%esi)
    jne fail_caps
    add $4,%esi
    loop check_caps
    /* prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0). */
    mov $172,%eax
    mov $38,%ebx
    mov $1,%ecx
    xor %edx,%edx
    xor %esi,%esi
    xor %edi,%edi
    push %ebp
    xor %ebp,%ebp
    int $0x80
    pop %ebp
    test %eax,%eax
    jne fail_nnp
    /* execve(argv[1], &argv[1], envp) */
    mov 8(%ebp),%ebx
    lea 8(%ebp),%ecx
    mov (%ebp),%edx
    lea 8(%ebp,%edx,4),%edx
    mov $11,%eax
    int $0x80
    jmp fail_exec
check_ids:
    cmpl $1000,(%ebx)
    jne fail_verify
    cmpl $1000,4(%ebx)
    jne fail_verify
    cmpl $1000,8(%ebx)
    jne fail_verify
    ret
/* Keep distinct exit codes and serial messages for diagnosis. */
.macro fail label,msg,code
\label:
    mov $4,%eax
    mov $2,%ebx
    mov $\msg,%ecx
    mov $\msg\()_end-\msg,%edx
    int $0x80
    mov $1,%eax
    mov $\code,%ebx
    int $0x80
    hlt
.endm
fail fail_args,m_args,101
fail fail_groups,m_groups,102
fail fail_gid,m_gid,103
fail fail_uid,m_uid,104
fail fail_verify,m_verify,105
fail fail_caps,m_caps,106
fail fail_nnp,m_nnp,107
fail fail_exec,m_exec,108
.section .rodata
.macro message label, str
\label: .ascii "\str\n"
\label\()_end:
.endm
message m_args,"BENTO_DROP_FAILED args"
message m_groups,"BENTO_DROP_FAILED setgroups"
message m_gid,"BENTO_DROP_FAILED setresgid"
message m_uid,"BENTO_DROP_FAILED setresuid"
message m_verify,"BENTO_DROP_FAILED identity verification"
message m_caps,"BENTO_DROP_FAILED capabilities"
message m_nnp,"BENTO_DROP_FAILED no_new_privs"
message m_exec,"BENTO_DROP_FAILED exec"
.section .data
.align 4
cap_header: .long 0x20080522,0
.section .bss
.align 4
ids: .space 12
cap_data: .space 24
.section .note.GNU-stack,"",@progbits
